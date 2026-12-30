export interface Channel {
  id: number;
  name: string;
  origin: string;
  revision: number;
  subscribers: number;
}

export const noticeModes = ['off', 'failed', 'incident', 'success', 'both'] as const;
export type NoticeMode = (typeof noticeModes)[number];

export interface Notice {
  mode: NoticeMode;
  channel_id?: number;
  revision?: number;
  threshold?: number;
  name?: string;
  streak?: number;
}

export interface Delivery {
  id: number;
  held_until?: number | null;
  superseded?: boolean;
  channel: string;
  payload: {
    event: string;
    event_id: string;
    task_id?: number;
    alert_id?: number;
    time?: number;
    resumed?: boolean;
    name: string;
  };
  state: 'queued' | 'sending' | 'delivered' | 'failed' | 'retired';
  attempts: number;
  detail: string;
  next_at: number;
  updated_at: number;
}

export const channelUrl = '/notifications/channels';
