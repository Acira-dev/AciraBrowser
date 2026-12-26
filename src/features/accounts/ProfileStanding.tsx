import { useProfileRing } from "../../runtime/feedback";
import { Seal, type SealKind } from "../feedback/Seal";
import { pointsLabel } from "../feedback/words";
import "./profile-switcher.css";

/** A profile's standing in its row (B2, co-founder 17 Nov): its rank token (the rank's seal, else the Early Member one when the mark is set, else none) and its points, from the local copies (no request). Nothing for a profile that shows
 * nothing (the switch is off, no readable key). The token is a picture only; the points are read out. `inBlock` is the number the contributor block's chip shows under the menu's list: the same number is not said twice (8 Dec). 'wait' while the block has not
 * heard from main yet: the number is not drawn first and taken away a moment later. Used by the profile menu and by the account row of Settings › Profiles. */
export function ProfileStanding({ profileId, inBlock = null }: { profileId: string; inBlock?: number | "wait" | null }) {
  const ring = useProfileRing(profileId);
  if (ring.points === null || ring.points === undefined) return null;
  const kind: SealKind | null = ring.rank ?? (ring.mark ? "early" : null);
  const points = inBlock === "wait" || ring.points === inBlock ? null : pointsLabel(ring.points);
  if (!kind && !points) return null;
  return (
    <span className="pf-standing">
      {kind && <span className="pf-token" aria-hidden="true"><Seal kind={kind} size={16} /></span>}
      {points && <span className="pf-points">{points}</span>}
    </span>
  );
}
