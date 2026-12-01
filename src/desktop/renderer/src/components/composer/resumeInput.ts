export function isResumeInput(input: string, attachmentCount: number): boolean {
  return attachmentCount === 0 && input.trim() === "";
}
