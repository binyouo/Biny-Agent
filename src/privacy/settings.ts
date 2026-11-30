export interface RedactionSettings {
  enabled: boolean;
}

export const defaultRedactionSettings: RedactionSettings = { enabled: false };

export function redactionWanted(settings: RedactionSettings | undefined): boolean {
  return settings?.enabled === true;
}
