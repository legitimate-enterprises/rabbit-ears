// The question a station's owner is asked once a change is saved: whether it takes effect now.
// The dialog's server error stays in it.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ok } from "@rabbit-ears/core";
import { Dialog, ErrorLine, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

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
