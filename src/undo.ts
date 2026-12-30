import {Context, Form, JSONObject, RedisClient} from "@devvit/public-api";

type BanRecord = {
    type: "ban";
    subreddit: string;
    actionedAt: number;
    expiresAt?: number;
}

export type NoteRecord = {
    type: "note";
    subreddit: string;
    actionedAt: number;
    noteId: string;
    label: string;
}

export type UndoRecord = BanRecord | NoteRecord;

function recordsKey(userId: string): string {
    return `undo:${userId}`;
}

function recordField(record: UndoRecord): string {
    return record.type === "ban" ? `ban:${record.subreddit.toLowerCase()}` : `note:${record.noteId}`;
}

/** Remember an action so it can be undone. Never throws: the action itself has already succeeded. */
export async function saveUndoRecord({redis}: Context, userId: string | undefined, record: UndoRecord): Promise<void> {
    if (!userId) {
        return;
    }
    try {
        await redis.hSet(recordsKey(userId), {[recordField(record)]: JSON.stringify(record)});
    } catch (e) {
        console.error(`Error saving undo record for r/${record.subreddit}: ${e}`);
    }
}

/** Forget an undone action. Never throws: the undo itself has already succeeded. */
export async function deleteUndoRecord(redis: RedisClient, userId: string, record: UndoRecord): Promise<void> {
    try {
        await redis.hDel(recordsKey(userId), [recordField(record)]);
    } catch (e) {
        console.error(`Error deleting undo record for r/${record.subreddit}: ${e}`);
    }
}

/** Load the actions that can still be undone, newest first. Bans that have run out are skipped. */
export async function loadUndoRecords(redis: RedisClient, userId: string): Promise<UndoRecord[]> {
    const data = await redis.hGetAll(recordsKey(userId)) || {};
    return Object.values(data)
        .map((value) => JSON.parse(value) as UndoRecord)
        .filter((record) => record.type === "note" || !record.expiresAt || record.expiresAt > Date.now())
        .sort((a, b) => b.actionedAt - a.actionedAt);
}

function noteOptionLabel(note: NoteRecord): string {
    const label = note.label
        .split("_")
        .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
        .join(" ");
    return `r/${note.subreddit}: ${label} (${new Date(note.actionedAt).toISOString().slice(0, 10)})`;
}

/**
 * Only the most recent BanHammer action is selected by default, so submitting the form as is undoes that action.
 */
export function generateUndoForm(data: JSONObject): Form {
    const records = (data.records || []) as UndoRecord[];
    const bans = records.filter((record) => record.type === "ban");
    const notes = records.filter((record): record is NoteRecord => record.type === "note");
    const latest = records[0]?.actionedAt;
    const fields: Form["fields"] = [
        {
            defaultValue: bans.some((ban) => ban.actionedAt === latest),
            helpText: "Toggle to unban the user from the subreddit(s) below.",
            label: "Unban User?",
            name: "unbanUser",
            type: "boolean",
        },
        {
            defaultValue: bans.length > 0
                ? bans.map((ban) => ban.subreddit).join("\n")
                : data.fallbackSubreddits as string || "",
            helpText: bans.length > 0
                ? "Subreddits this user was banned from with BanHammer. One subreddit per line, case-insensitive."
                : "No BanHammer bans are on record for this user, so these are your default subreddits. One subreddit per line, case-insensitive.",
            label: "Unban Subreddits",
            name: "unbanSubreddits",
            type: "paragraph",
        },
    ];
    if (notes.length > 0) {
        fields.push({
            defaultValue: notes.filter((note) => note.actionedAt === latest).map((note) => note.noteId),
            helpText: "Mod notes added to this user with BanHammer. The selected notes will be deleted.",
            label: "Mod Notes to Delete",
            multiSelect: true,
            name: "noteIds",
            options: notes.map((note) => ({label: noteOptionLabel(note), value: note.noteId})),
            type: "select",
        });
    }
    return {
        acceptLabel: "Undo",
        fields,
        title: `Undo BanHammer for u/${data.username}`,
    };
}
