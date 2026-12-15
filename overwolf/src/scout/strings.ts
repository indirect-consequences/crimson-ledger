// Everything the user reads from Scout, word for word as logger/internal/app/strings.go and the pipeline.
export const MSG = {
  needSettings: "Enter the server address and API key, then press Start.",
  needLogsDir: "Choose the folder that holds your World of Warcraft combat logs.",
  badLogsDir: "That folder does not exist or is not a folder.",
  keyRejected: "API key rejected. Check the key and press Start.",
  noServerYet: "Can't reach the server yet. The scout will keep trying.",
  insecureLan: "This address is not encrypted (http://). That is only safe on your own computer.",
  stopped: "Stopped.",
  started: "Started.",
  reading: "Reading the newest combat log.",
  checking: "Checking the server...",
  cantReach: "Can't reach the server. Will keep trying.",
  invalidBatch: "A batch was not valid and was skipped.",
  dropped: (n: number): string => `${n} batches dropped (offline too long)`,
} as const;
