import { departed, noteDeparted } from "./departures";
import { verify, type Identity } from "./crypto";
import { accessBody, revokeBody } from "./channelProtocol";
export type Member = {
  id: string;
  state: string;
  grant: string | null;
  revoke?: string | null;
};
/** Private-post recipients: me, plus active members with my valid grant and no valid revoke. */
export function privateRecipients(
  identity: Identity,
  channel: string,
  members: Member[],
) {
  // A valid removal is permanent; remember it so a relay cannot later restore the old grant.
  noteDeparted(
    "channel",
    channel,
    members
      .filter(
        (m) =>
          !!m.revoke &&
          verify(identity.card, revokeBody(channel, m.id), m.revoke),
      )
      .map((m) => m.id),
  );
  const gone = departed("channel", channel);
  return members.filter(
    (m) =>
      m.state === "active" &&
      !gone.has(m.id) &&
      (m.id === identity.card.id ||
        (verify(identity.card, accessBody(channel, m.id), m.grant || "") &&
          !(
            m.revoke &&
            verify(identity.card, revokeBody(channel, m.id), m.revoke)
          ))),
  );
}
