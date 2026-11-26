import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from "electron";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { SidecarClient } from "./sidecarClient";
import { serveWorkspaceImage } from "./imageProtocol";
import { IMAGE_PROTOCOL_SCHEME } from "../shared/imageUrl";

// Standard+secure lets the dev http origin and the packaged file:// origin both
// load `hancode-img` resources as images. Must run before app ready.
protocol.registerSchemesAsPrivileged([
  { scheme: IMAGE_PROTOCOL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let mainWindow: InstanceType<typeof BrowserWindow> | undefined;
let sidecar: SidecarClient;
/** Canonical root of the open workspace; the boundary for image serving. */
let imageWorkspaceRoot: string | undefined;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    title: "HanCode Desktop",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  sidecar.onAgentEvent(event => {
    mainWindow?.webContents.send("agent:event", event);
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

app.whenReady().then(() => {
  ensureUserConfig();
  sidecar = new SidecarClient(app);
  registerIpc();
  // Serves workspace images to <img> tags in the renderer; validation (path
  // containment, extension whitelist, size cap) happens in serveWorkspaceImage.
  protocol.handle(IMAGE_PROTOCOL_SCHEME, async request => {
    const result = await serveWorkspaceImage(request.url, imageWorkspaceRoot);
    if (result.status === 200) {
      return new Response(new Uint8Array(result.buffer), { headers: { "content-type": result.contentType } });
    }
    return new Response(result.message, { status: result.status });
  });
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", async () => {
  // Let the sidecar flush + close the current session before it is killed, so
  // the archive reflects the work done up to window close.
  await sidecar.shutdown().catch(() => {});
  sidecar.dispose();
  if (process.platform !== "darwin") app.quit();
});

/**
 * Seeds `hancode.config.json` in userData on first launch so users have an
 * obvious place to put their API key. The sidecar reads it from there
 * (HANCODE_CONFIG_DIR) when the app is packaged.
 */
function ensureUserConfig(): void {
  const target = join(app.getPath("userData"), "hancode.config.json");
  if (existsSync(target)) return;
  const source = app.isPackaged
    ? join(process.resourcesPath, "hancode.config.example.json")
    : join(app.getAppPath(), "hancode.config.example.json");
  if (!existsSync(source)) return;
  try {
    copyFileSync(source, target);
  } catch (error) {
    console.error(`[hancode] failed to seed user config: ${error}`);
  }
}

function registerIpc(): void {
  ipcMain.handle("workspace:pick", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ["openDirectory"],
      title: "Select HanCode workspace",
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle("workspace:open", async (_event, workspacePath: string) => {
    const info = await sidecar.openWorkspace(workspacePath) as { workspaceRoot?: string };
    // loadConfig already realpath-resolves the root; keep it as the serving
    // boundary so images from a previous workspace stop resolving after a switch.
    imageWorkspaceRoot = info.workspaceRoot;
    return info;
  });

  ipcMain.handle("workspace:attach", async (_event, workspacePath: string) => {
    const info = await sidecar.attachWorkspace(workspacePath) as { workspaceRoot?: string };
    imageWorkspaceRoot = info.workspaceRoot;
    return info;
  });

  ipcMain.handle("workspace:info", async () => {
    return await sidecar.getWorkspaceInfo();
  });

  ipcMain.handle("session:list", async () => {
    return await sidecar.listSessions();
  });

  ipcMain.handle("session:resume", async (_event, sessionId: string) => {
    const info = await sidecar.resumeSession(sessionId) as { workspaceRoot?: string };
    imageWorkspaceRoot = info.workspaceRoot;
    return info;
  });

  ipcMain.handle("workspace:show-in-folder", async (_event, workspacePath: string) => {
    await shell.openPath(workspacePath);
  });

  ipcMain.handle("task:start", async (_event, prompt: string, images?: Array<{ mediaType: string; data: string }>) => {
    const taskId = `desktop-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await sidecar.startTask(taskId, prompt, images);
    return { taskId };
  });

  ipcMain.handle("task:stop", async (_event, taskId: string) => {
    await sidecar.stopTask(taskId);
  });

  ipcMain.handle("session:clear", async () => {
    return await sidecar.clearSession();
  });

  ipcMain.handle("permission:setMode", async (_event, mode: string) => {
    await sidecar.setPermissionMode(mode);
  });

  ipcMain.handle("config:get", async () => {
    return await sidecar.getConfig();
  });

  ipcMain.handle("config:update", async (_event, config: Record<string, unknown>) => {
    return await sidecar.updateConfig(config);
  });

  ipcMain.handle("profiles:list", async () => {
    return await sidecar.listProfiles();
  });

  ipcMain.handle("profiles:save", async (_event, name: string, config: Record<string, unknown>) => {
    return await sidecar.saveProfile(name, config);
  });

  ipcMain.handle("profiles:delete", async (_event, name: string) => {
    return await sidecar.deleteProfile(name);
  });

  ipcMain.handle("profiles:activate", async (_event, name: string) => {
    return await sidecar.activateProfile(name);
  });

  ipcMain.handle("skills:list", async () => {
    return await sidecar.listSkills();
  });

  ipcMain.handle("skills:setDisabled", async (_event, disabled: string[]) => {
    return await sidecar.setDisabledSkills(disabled);
  });

  // Opens the active hancode.config.json in the system's default editor.
  ipcMain.handle("config:open-file", async () => {
    const { path } = await sidecar.getConfig();
    // openPath resolves with "" on success and an error description otherwise.
    const errorMessage = await shell.openPath(path);
    if (errorMessage) throw new Error(errorMessage);
  });

  ipcMain.handle("shell:openExternal", async (_event, url: string) => {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Only http/https links can be opened.");
    await shell.openExternal(parsed.toString());
  });

  ipcMain.handle("confirmation:respond", async (_event, confirmationId: string, allowed: boolean) => {
    await sidecar.respondConfirmation(confirmationId, allowed);
  });
}
