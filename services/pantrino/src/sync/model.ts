import type { NativeKitchenAction, KitchenSync, Leftover } from "@tools-platform/service/kitchen-contract";

/** An answer as Tools sent it, with the tag Tools gave exactly this content. They are one value, so a tag never outlives its content. */
export type Tagged<T> = T & Readonly<{ tag?: string }>;

/** A change the person made that the server has not confirmed yet. Changes apply in `seq` order. */
export type OutboxItem = Readonly<{ seq: number; clientActionId: string; kitchenId: string; queuedAt: string; action: QueuedAction }>;

/** Every change except copying a recipe to another kitchen, which stays on the web. */
export type QueuedAction = Exclude<NativeKitchenAction, { type: "recipe.copy" | "leftover.restore" }>
  | (Extract<NativeKitchenAction, { type: "leftover.restore" }> & { preview?: Leftover });

/** A change the server refused. The app shows it until the person dismisses it. */
export type Notice = Readonly<{ clientActionId: string; message: string }>;

/** What the app shows about a change that did not happen: the server refused it, or the phone could not store it. */
export type RefusedPortion = Pick<Extract<QueuedAction, { type: "batch.log" }>, "id" | "day" | "meal"> & { kitchenId: string };
export type SyncNotice = (Notice & { portion?: RefusedPortion }) | Readonly<{ clientActionId: string; unsaved: true }>;

export type SyncStatus =
  | Readonly<{ kind: "local"; persistence: "saved" | "saving" | "failed" }>
  | Readonly<{ kind: "idle"; syncedAt: string | null }>
  | Readonly<{ kind: "syncing" }>
  | Readonly<{ kind: "offline"; syncedAt: string | null }>
  | Readonly<{ kind: "failed"; message: string; blocked?: {
      item: OutboxItem;
      repair: (instructions: string | null) => Promise<void>;
    } }>;

export type { KitchenSync };
