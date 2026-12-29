/** What a message is about, as the mail's subject names it: a service, or anything else. In the form's order. */
export const TOPICS = { recording: 'Recording', mix: 'Mix', mastering: 'Mastering', other: 'Other' } as const;

export type Topic = keyof typeof TOPICS;
