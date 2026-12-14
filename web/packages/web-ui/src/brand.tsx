import type { ReactNode } from "react";
import { Link } from "react-router";
import { Logo } from "./icon";

/**
 * The heading that names the place, the server's name, with the mark unless told not to, a link
 * (home by default; false for none) and what follows the name.
 */
export function Brand({
  name,
  mark = true,
  to = "/",
  children,
}: {
  name: string;
  mark?: boolean;
  to?: string | false;
  children?: ReactNode;
}) {
  const inner = (
    <>
      {mark ? <Logo /> : null}
      <span className="name">{name}</span>
      {children}
    </>
  );
  return to ? (
    <Link className="brand" to={to} title={name}>
      {inner}
    </Link>
  ) : (
    <span className="brand" title={name}>
      {inner}
    </span>
  );
}
