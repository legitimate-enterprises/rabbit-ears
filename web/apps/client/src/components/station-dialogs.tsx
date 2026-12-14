// The two questions a station's owner is asked: whether a change takes effect now, and whether
// to delete. Each is a dialog whose server error stays in it.
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ok } from "@rabbit-ears/core";
import { Dialog, ErrorLine, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

/** A confirmation naming what goes; act's errors stay in the dialog. */
export function ConfirmDelete({
  heading,
  note,
  act,
  onClose,
}: {
  heading: string;
  note: ReactNode;
  act: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  return (
    <Dialog title={heading} onClose={onClose}>
      <p className="sub">{note}</p>
      <ErrorLine message={error} />
      <div className="end">
        <button className="btn s" type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn p"
          type="button"
          onClick={() => {
            setError(undefined);
            act().then(onClose, (x) => setError(messageOf(x)));
          }}
        >
          Delete
        </button>
      </div>
    </Dialog>
  );
}

/**
 * Reschedule now? once the owner has saved a station or changed what it plays: Now ends the
 * schedule after what is on, Later keeps it. Either answer runs then.
 */
function Reschedule({
  stationId,
  then,
  onClose,
}: {
  stationId: string;
  then?: () => void;
  onClose: () => void;
}) {
  const { api } = useSession();
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const later = () => (onClose(), then?.());
  return (
    <Dialog title="Reschedule now?" onClose={onClose}>
      <p className="sub">
        Now: what is on finishes, then the new schedule starts. Later: what is scheduled plays out,
        and the change follows as the schedule is extended.
      </p>
      <ErrorLine message={error} />
      <div className="end">
        <button className="btn s" type="button" onClick={later}>
          Later
        </button>
        <button
          className="btn p"
          type="button"
          onClick={() => {
            setError(undefined);
            ok(api.POST("/stations/{stationId}/reschedule", { params: { path: { stationId } } }))
              .then(() => qc.invalidateQueries({ queryKey: ["station", stationId] }))
              .then(later, (x) => setError(messageOf(x)));
          }}
        >
          Now
        </button>
      </div>
    </Dialog>
  );
}

/** Asks whether to reschedule: ask(stationId, then) opens it, and `dialog` is drawn by the caller. */
export function useReschedule() {
  const [asking, setAsking] = useState<{ stationId: string; then?: () => void }>();
  return {
    ask: (stationId: string, then?: () => void) => setAsking({ stationId, then }),
    dialog: asking ? <Reschedule {...asking} onClose={() => setAsking(undefined)} /> : null,
  };
}
