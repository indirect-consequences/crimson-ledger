// Production adapters for the ports. The only file (with main windows code) that touches the `overwolf` global.
import type { FilePort } from "./file-kv";
import type { GamePort, IoPort } from "./ports";

/** World of Warcraft's Overwolf class id. Verify against https://dev.overwolf.com/ow-native/guides/general-tech/games-ids */
export const WOW_GAME_ID = 765;

const classIdOf = (id: number): number => Math.floor(id / 10);

export class OverwolfIo implements IoPort {
  dir(path: string) {
    return new Promise<Array<{ name: string; type: string }>>((res, rej) =>
      overwolf.io.dir(path, (r) => (r.success ? res(r.data ?? []) : rej(new Error(r.error ?? "dir failed")))));
  }
  exists(path: string) {
    return new Promise<boolean>((res) => overwolf.io.exist(path, (r) => res(r.success && r.exist === true)));
  }
  listen(id: string, path: string, opts: { skipToEnd: boolean }, onLine: (l: string) => void, onEnd: (reason: string) => void) {
    return new Promise<void>((res) => {
      let registered = false;
      overwolf.io.listenOnFile(id, path, { skipToEnd: opts.skipToEnd, encoding: "UTF8" }, (r) => {
        if (!registered) { registered = true; res(); }
        if (!r.success) return onEnd(r.error ?? "listen failed");
        if (r.state === "terminated" || r.state === "truncated") return onEnd(r.state);
        if (r.content !== undefined && r.content !== "") onLine(r.content);
      });
    });
  }
  stopListen(id: string) { overwolf.io.stopFileListener(id); }
}

/** Settings file location: Local AppData is outside Overwolf's per-app storage, so removing the app leaves it alone. */
export function settingsFilePath(): string | null {
  const base = overwolf.io.paths?.localAppData;
  return base ? `${base.replace(/[\\/]+$/, "")}\\CrimsonLedger\\overwolf-settings.json` : null;
}

export class OverwolfFiles implements FilePort {
  read(path: string) {
    return new Promise<string | null>((res) => overwolf.io.readFileContents(path, "UTF8", (r) => res(r.success && typeof r.content === "string" ? r.content : null)));
  }
  write(path: string, text: string) {
    return new Promise<boolean>((res) => overwolf.io.writeFileContents(path, text, "UTF8", false, (r) => res(r.success)));
  }
}

export class OverwolfGame implements GamePort {
  isRunning() {
    return new Promise<boolean>((res) => overwolf.games.getRunningGameInfo((g) => res(!!g && g.isRunning && classIdOf(g.id) === WOW_GAME_ID)));
  }
  onRunningChanged(cb: (running: boolean) => void) {
    const h = (e: overwolf.games.GameInfoUpdated) => {
      if (e.gameInfo && classIdOf(e.gameInfo.id) === WOW_GAME_ID && (e.runningChanged || e.gameChanged)) cb(e.gameInfo.isRunning);
    };
    overwolf.games.onGameInfoUpdated.addListener(h);
    return () => overwolf.games.onGameInfoUpdated.removeListener(h);
  }
}
