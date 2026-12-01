export interface CommandCardData {
  title: string;
  sections: CommandCardSection[];
}

export interface CommandCardSection {
  rows: CommandCardRow[];
}

export interface CommandCardRow {
  label: string;
  value: CommandCardValue | CommandCardValue[];
  tone?: "dim" | "muted" | "accent" | "success" | "warning" | "error";
  detail?: boolean;
}

export type CommandCardValue =
  | string
  | { text: string; style?: CardValueStyle }
  | { tokens: number; style?: CardValueStyle };

export type CardValueStyle = "dim" | "muted" | "bold" | "accent" | "success" | "warning" | "error";
