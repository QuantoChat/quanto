import {
  sign,
  verify,
  validateCard,
  type Identity,
  type Card,
  type Content,
  type Envelope,
} from "./crypto";
export type Channel = {
  id: string;
  name: string;
  handle: string;
  owner: string;
  visibility: "public" | "private";
  proof: string;
  card: Card;
  state?: string;
  count: number;
};
export type ChannelPost = {
  id: string;
  channel: string;
  owner: string;
  time: number;
  content?: Content;
  packets?: Envelope[];
  proof: string;
};
export const channelBody = (
  c: Pick<Channel, "id" | "name" | "handle" | "owner" | "visibility">,
) => ({
  domain: "quanto.channel.v1",
  id: c.id,
  name: c.name,
  handle: c.handle,
  owner: c.owner,
  visibility: c.visibility,
});
export const accessBody = (channel: string, member: string) => ({
  domain: "quanto.channel.access.v1",
  channel,
  member,
});
export const postBody = (p: Omit<ChannelPost, "proof">) => ({
  domain: "quanto.channel.post.v1",
  id: p.id,
  channel: p.channel,
  owner: p.owner,
  time: p.time,
  ...(p.content ? { content: p.content } : {}),
  ...(p.packets ? { packets: p.packets } : {}),
});
export function signedPost(
  i: Identity,
  p: Omit<ChannelPost, "proof">,
): ChannelPost {
  return { ...p, proof: sign(i, postBody(p)) };
}
export function validPost(p: ChannelPost, c: Card) {
  return p.owner === c.id && verify(c, postBody(p), p.proof);
}

/** Owner-signed removal of a private channel member. */
export const revokeBody = (channel: string, member: string) => ({
  domain: "quanto.channel.revoke.v1",
  channel,
  member,
});
/** Validates relay-supplied channel metadata against the owner-signed channel body. */
export async function verifyChannel(c: Channel): Promise<Channel> {
  await validateCard(c?.card);
  if (
    !c ||
    c.owner !== c.card.id ||
    !["public", "private"].includes(c.visibility) ||
    !verify(c.card, channelBody(c), c.proof)
  )
    throw Error("Channel signature rejected.");
  return c;
}
