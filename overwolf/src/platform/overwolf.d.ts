// Minimal typings for the parts of the Overwolf API this app uses (https://dev.overwolf.com/ow-native/).
// Kept hand-written and small on purpose: every function declared here has an adapter and a test double.
declare namespace overwolf {
  interface Result { success: boolean; error?: string }
  namespace io {
    interface DirEntry { name: string; type: "file" | "dir" | string }
    interface DirResult extends Result { data?: DirEntry[] }
    interface ListenResult extends Result { state?: "started" | "running" | "terminated" | "truncated"; content?: string }
    function dir(path: string, cb: (r: DirResult) => void): void;
    function exist(path: string, cb: (r: Result & { exist?: boolean }) => void): void;
    function listenOnFile(id: string, path: string, options: { skipToEnd?: boolean; encoding?: string }, cb: (r: ListenResult) => void): void;
    function stopFileListener(id: string): void;
    function readFileContents(path: string, encoding: string, cb: (r: Result & { content?: string }) => void): void;
    function writeFileContents(path: string, content: string, encoding: string, triggerUacIfRequired: boolean, cb: (r: Result) => void): void;
    const paths: { localAppData?: string; documents?: string };
  }
  namespace games {
    interface RunningGameInfo { id: number; classId: number; isRunning: boolean; title?: string }
    interface GameInfoUpdated { gameInfo?: RunningGameInfo; runningChanged?: boolean; gameChanged?: boolean }
    function getRunningGameInfo(cb: (r: RunningGameInfo | null) => void): void;
    const onGameInfoUpdated: { addListener(cb: (e: GameInfoUpdated) => void): void; removeListener(cb: (e: GameInfoUpdated) => void): void };
  }
  namespace windows {
    interface WindowResult extends Result { window?: { id: string; name: string } }
    function getMainWindow(): Window & Record<string, unknown>;
    function obtainDeclaredWindow(name: string, cb: (r: WindowResult) => void): void;
    function restore(id: string, cb?: (r: Result) => void): void;
    function minimize(id: string, cb?: (r: Result) => void): void;
    function close(id: string, cb?: (r: Result) => void): void;
    function dragMove(id: string): void;
    function getCurrentWindow(cb: (r: WindowResult) => void): void;
  }
  namespace utils {
    function placeOnClipboard(text: string): void;
  }
  namespace extensions {
    const onAppLaunchTriggered: { addListener(cb: (e: { origin: string }) => void): void };
  }
  namespace settings {
    namespace hotkeys {
      function onPressed(): void;
    }
  }
}
interface Window { overwolf?: typeof overwolf }
