// What the Settings cards share: the settings read, a save that merges the server's answer, and
// a text input that saves as a native change does.
import { useRef, type InputHTMLAttributes } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { Input } from "@rabbit-ears/web-ui";
import { useAdmin } from "../session";

export const SETTINGS = ["settings"];

/** Saves part of the settings, sending the server's name beside it, and shows what comes back. */
export function useSaveSettings() {
  const { api } = useAdmin();
  const qc = useQueryClient();
  return async (patch: Partial<Schemas["SettingsInput"]>) => {
    const s = qc.getQueryData<Schemas["Settings"]>(SETTINGS)!;
    const saved = await ok(api.PUT("/settings", { body: { serverName: s.serverName, ...patch } }));
    qc.setQueryData<Schemas["Settings"]>(SETTINGS, (old) => ({ ...old!, ...saved }));
    return saved;
  };
}

/**
 * A text input that commits on leaving it or Enter, and only if its text changed since it was
 * entered, as the browser's change event does, not on each key.
 */
export function CommitInput({
  value,
  set,
  commit,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  set: (value: string) => void;
  commit: (value: string) => void;
}) {
  const entered = useRef(value);
  const done = () => {
    if (value === entered.current) return;
    entered.current = value;
    commit(value);
  };
  return (
    <Input
      {...props}
      value={value}
      onChange={(e) => set(e.currentTarget.value)}
      onFocus={() => void (entered.current = value)}
      onBlur={done}
      onKeyDown={(e) => e.key === "Enter" && done()}
    />
  );
}
