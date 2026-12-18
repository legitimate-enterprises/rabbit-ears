// Every admin page loads inside one of these: placeholders while its first data is read, and
// its error with Retry in place of it when that fails. A failure because the device was signed
// out signs out, and one because another tab locked the device opens Who's watching.
import { Component, Suspense, useEffect, type ReactNode } from "react";
import { QueryErrorResetBoundary } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { TRY_AGAIN } from "@rabbit-ears/core/copy";
import { ApiError } from "@rabbit-ears/core";
import { messageOf } from "@rabbit-ears/web-ui";
import { toWho, useAdmin } from "../session";

class Boundary extends Component<
  {
    children: ReactNode;
    fallback: (error: unknown, retry: () => void) => ReactNode;
    reset: () => void;
  },
  { error?: unknown; failed: boolean }
> {
  state = { failed: false, error: undefined as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }
  retry = () => {
    this.props.reset();
    this.setState({ failed: false, error: undefined });
  };
  render() {
    return this.state.failed
      ? this.props.fallback(this.state.error, this.retry)
      : this.props.children;
  }
}

function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const { signOut } = useAdmin();
  const signedOut = error instanceof ApiError && error.status === 401;
  const locked = error instanceof ApiError && error.code === "device_locked";
  useEffect(() => {
    if (signedOut) signOut();
    else if (locked) toWho();
  }, [signedOut, locked, signOut]);
  if (signedOut || locked) return null;
  return (
    <>
      <p className="err" role="alert">
        {messageOf(error)}
      </p>
      <button type="button" className="ib" onClick={retry}>
        {TRY_AGAIN}
      </button>
    </>
  );
}

export function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  // Moves within an extension's pages keep its element, which the contract hands a new host.
  const page = /^\/x\/[^/]+/.exec(pathname)?.[0] ?? pathname;
  return (
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <Boundary
          key={page}
          reset={reset}
          fallback={(e, retry) => <PageError error={e} retry={retry} />}
        >
          <Suspense
            fallback={
              <>
                <div className="skel" />
                <div className="skel" />
              </>
            }
          >
            {children}
          </Suspense>
        </Boundary>
      )}
    </QueryErrorResetBoundary>
  );
}
