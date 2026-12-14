// A button that copies text and reads Copied for two seconds.
import { useEffect, useState } from "react";
import { copy } from "./common";

export function CopyTextButton({
  text,
  label = "Copy",
  primary,
}: {
  text: string;
  label?: string;
  primary?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className={primary ? "ib p" : "ib"}
      onClick={() => (void copy(text), setCopied(true))}
    >
      {copied ? "Copied" : label}
    </button>
  );
}
