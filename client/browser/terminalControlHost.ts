export type TerminalControlHost = {
  sendTake(explicit: boolean, revision: number): void;
  sendRelease(): void;
  sendInput(data: Uint8Array): void;
  setInputNotice(text: string): void;
  setStdin(enabled: boolean): void;
  setStatus(text: string, active?: boolean): void;
  showTake(visible: boolean): void;
  showError(message: string): void;
  clearError(): void;
  focus(): void;
  fit(): void;
};
