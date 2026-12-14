// Every page loads inside one of these: "Loading" while its first data is read, and its error
// in place of it when that fails. A failure because the device was signed out signs out, and
// one because another tab locked the device opens Who's watching.
import { Component, Suspense, useEffect, type ReactNode } from "react";
import { useLocation } from "react-router";
import { ApiError } from "@rabbit-ears/core";
import { messageOf, report } from "@rabbit-ears/web-ui";
import { useToWho } from "../hooks/use-to-who";
import { useSession } from "../session";

class Boundary extends Component<
  { children: ReactNode; fallback: (error: unknown) => ReactNode },
  { failed: boolean; error?: unknown }
> {
  state = { failed: false, error: undefined as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }
  render() {
    return this.state.failed ? this.props.fallback(this.state.error) : this.props.children;
  }
}

function PageError({ error }: { error: unknown }) {
  const { signOut } = useSession();
  const toWho = useToWho();
  const key = useLocation().pathname.split("/")[1] || "home";
  const signedOut = error instanceof ApiError && error.status === 401;
  const locked = error instanceof ApiError && error.code === "device_locked" && key !== "who";
  useEffect(() => {
    if (signedOut) signOut();
    else if (locked) toWho();
    else report(key, error);
  }, [error]); // eslint-disable-line react-hooks/exhaustive-deps
  if (signedOut || locked) return null;
  return (
    <p className="err" role="alert">
      {messageOf(error)}
    </p>
  );
}

export function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  return (
    <Boundary key={pathname + search} fallback={(e) => <PageError error={e} />}>
      <Suspense fallback={<p className="sub">Loading</p>}>{children}</Suspense>
    </Boundary>
  );
}
