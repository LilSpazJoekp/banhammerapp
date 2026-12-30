import {beforeEach, describe, expect, it, vi} from "vitest";

type Handler = (event: any, context: any) => Promise<void>;
type RegisteredForm = { generate: (data: any) => any, submit: Handler };

const app = vi.hoisted(() => ({
    menu: {} as Record<string, (event: any, context: any) => Promise<void>>,
}));

vi.mock("@devvit/public-api", () => {
    class Comment {
    }

    class Post {
    }

    return {
        Comment,
        Post,
        SettingScope: {App: "app", Installation: "installation"},
        Devvit: {
            configure: () => {},
            addSchedulerJob: () => {},
            addSettings: () => {},
            addTrigger: () => {},
            addMenuItem: (item: any) => {
                app.menu[item.label] = item.onPress;
            },
            createForm: (generate: any, submit: any) => ({generate, submit}),
        },
    };
});

import {Post} from "@devvit/public-api";
import "./main.js";

const EVENT = {location: "post", targetId: "t3_post"};

/** A small in-memory Reddit, with the app and the moderator moderating Home, Other and Third. */
function createWorld() {
    const hashes: Record<string, Record<string, string>> = {};
    const strings: Record<string, string> = {};
    const banned = new Set<string>();
    const notes = new Map<string, string>();
    const moderated = new Set(["Home", "Other", "Third"]);
    const appModerated = new Set(["Home", "Other", "Third"]);
    const allNames = ["Home", "Other", "Third"];
    const subredditSettings: Record<string, Record<string, string>> = {};
    const toasts: string[] = [];
    const shown: { form: RegisteredForm, data: any }[] = [];
    const post = Object.assign(new (Post as any)(), {
        authorId: "t2_spammer",
        authorName: "spammer",
        body: "body",
        id: "t3_post",
        subredditName: "Home",
        title: "title",
    });
    let nextNote = 1;
    const listing = (items: any[]) => ({all: async () => items});
    const reddit = {
        addModNote: vi.fn(async ({subreddit}: any) => {
            const id = `ModNote_${nextNote++}`;
            notes.set(id, subreddit);
            return {id};
        }),
        banUser: vi.fn(async ({subredditName}: any) => {
            banned.add(subredditName);
        }),
        deleteModNote: vi.fn(async ({noteId}: any) => notes.delete(noteId)),
        getAppUser: async () => ({username: "banhammerapp"}),
        getBannedUsers: ({subredditName}: any) => listing(banned.has(subredditName) ? [{}] : []),
        getCurrentSubreddit: async () => ({name: "Home"}),
        getCurrentUser: async () => ({username: "mod"}),
        getModNotes: ({subreddit}: any) => listing(
            [...notes].filter(([, sub]) => sub === subreddit).map(([id]) => ({id})),
        ),
        getModerators: ({subredditName, username}: any) => listing(
            (username === "mod" ? moderated : appModerated).has(subredditName)
                ? [{getModPermissionsForSubreddit: async () => ["access"]}]
                : [],
        ),
        getPostById: async () => post,
        getSubredditInfoByName: async (name: string) => {
            const found = allNames.find((value) => value.toLowerCase() === name.toLowerCase());
            if (!found) {
                throw new Error("not found");
            }
            return {name: found};
        },
        getUserById: async () => ({username: "spammer"}),
        unbanUser: vi.fn(async (_: string, subredditName: string) => {
            banned.delete(subredditName);
        }),
    };
    const context = {
        reddit,
        redis: {
            get: async (key: string) => strings[key],
            global: {hGetAll: async (subreddit: string) => subredditSettings[subreddit] || {}},
            hDel: async (key: string, fields: string[]) => fields.forEach((field) => delete hashes[key]?.[field]),
            hGetAll: async (key: string) => ({...hashes[key]}),
            hSet: async (key: string, values: Record<string, string>) => {
                hashes[key] = {...hashes[key], ...values};
            },
            set: async (key: string, value: string) => {
                strings[key] = value;
            },
        },
        settings: {
            get: async (name: string) => (
                {enableGlobalRedis: "true", otherSubreddits: "other"} as Record<string, string>
            )[name],
        },
        subredditName: "Home",
        ui: {
            showForm: (form: RegisteredForm, data: any) => shown.push({form, data}),
            showToast: ({text}: any) => toasts.push(text),
        },
        userId: "t2_mod",
    };

    async function open(label: string) {
        await app.menu[label](EVENT, context);
        const {form, data} = shown[shown.length - 1];
        const rendered = form.generate(JSON.parse(JSON.stringify(data)));
        const fields = rendered.fields.flatMap((field: any) => field.type === "group" ? field.fields : [field]);
        const defaults = Object.fromEntries(fields.map((field: any) => [field.name, field.defaultValue]));
        return {
            defaults,
            fields,
            submit: (values: any = {}) => form.submit({values: {...defaults, ...values}}, context),
            title: rendered.title,
        };
    }

    return {
        appModerated, banned, hammer: async (values: any) => (
            await open("BanHammer User")
        ).submit(values), hashes, moderated, notes, openUndo: () => open("Undo BanHammer"), post, reddit, shown,
        subredditSettings, toasts,
    };
}

let world: ReturnType<typeof createWorld>;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    world = createWorld();
});

const BAN_AND_NOTE = {addNote: true, banSubreddits: "other", note: "spam", noteSubreddits: "other"};

describe("Undo BanHammer", () => {
    it("undoes a ban and its mod notes everywhere when submitted as is", async () => {
        await world.hammer(BAN_AND_NOTE);
        expect([...world.banned]).toEqual(["Home", "Other"]);
        expect(world.notes.size).toBe(2);

        const undo = await world.openUndo();
        expect(undo.title).toBe("Undo BanHammer for u/spammer");
        expect(undo.defaults.unbanUser).toBe(true);
        await undo.submit();

        expect(world.banned.size).toBe(0);
        expect(world.notes.size).toBe(0);
        expect(world.toasts[world.toasts.length - 1]).toBe("Unbanned from 2 subreddits. Deleted 2 mod notes");
        expect(Object.keys(world.hashes["undo:t2_spammer"])).toEqual([]);
    });

    it("selects only the latest action by default", async () => {
        await world.hammer(BAN_AND_NOTE);
        vi.advanceTimersByTime(60_000);
        await world.hammer({...BAN_AND_NOTE, banUser: false, noteSubreddits: ""});

        const undo = await world.openUndo();
        expect(undo.defaults.unbanUser).toBe(false);
        expect(undo.defaults.noteIds).toEqual(["ModNote_3"]);
        await undo.submit();

        expect(world.banned.size).toBe(2);
        expect([...world.notes.keys()]).toEqual(["ModNote_1", "ModNote_2"]);
    });

    it("leaves subreddits removed from the list banned", async () => {
        await world.hammer({banSubreddits: "other"});
        await (await world.openUndo()).submit({unbanSubreddits: "OTHER"});
        expect([...world.banned]).toEqual(["Home"]);
        expect((await world.openUndo()).defaults.unbanSubreddits).toBe("Home");
    });

    it("offers the default subreddits, untoggled, when no ban is on record", async () => {
        world.banned.add("Other");
        const undo = await world.openUndo();
        expect(undo.defaults).toEqual({unbanSubreddits: "home\nother", unbanUser: false});
        await undo.submit({unbanUser: true});
        expect(world.banned.size).toBe(0);
        expect(world.toasts).toEqual(["u/spammer is not banned from r/Home", "Unbanned from 1 subreddit"]);
    });

    it("does not offer temporary bans that have run out", async () => {
        await world.hammer({banSubreddits: "third", duration: 3});
        expect((await world.openUndo()).defaults.unbanSubreddits).toBe("Home\nThird");
        vi.advanceTimersByTime(3 * 24 * 60 * 60 * 1000 + 1);
        expect((await world.openUndo()).defaults).toEqual({unbanSubreddits: "home\nother", unbanUser: false});
    });

    it("refuses subreddits the moderator does not moderate, and still undoes the rest", async () => {
        await world.hammer(BAN_AND_NOTE);
        world.moderated.delete("Other");
        await (await world.openUndo()).submit();
        expect([...world.banned]).toEqual(["Other"]);
        expect([...world.notes.values()]).toEqual(["Other"]);
        expect(world.toasts).toContain("You do not have permission to unban users in r/Other!");
        expect((await world.openUndo()).defaults.unbanSubreddits).toBe("Other");
    });

    it("follows the other subreddit's deny lists", async () => {
        await world.hammer(BAN_AND_NOTE);
        world.subredditSettings.Other = {noteDenyList: "[\"home\"]", subredditDenyList: "[\"home\"]"};
        await (await world.openUndo()).submit();
        expect([...world.banned]).toEqual(["Other"]);
        expect([...world.notes.values()]).toEqual(["Other"]);
    });

    it("ignores note IDs that are not on record", async () => {
        world.notes.set("ModNote_foreign", "Other");
        await world.hammer(BAN_AND_NOTE);
        await (await world.openUndo()).submit({noteIds: ["ModNote_foreign"], unbanUser: false});
        expect(world.reddit.deleteModNote).not.toHaveBeenCalled();
    });

    it("stops listing a note that was already deleted on Reddit", async () => {
        await world.hammer({...BAN_AND_NOTE, banUser: false, noteSubreddits: ""});
        world.notes.clear();
        await (await world.openUndo()).submit();
        expect(world.toasts).toContain("Mod note in r/Home was already deleted");
        expect((await world.openUndo()).defaults).not.toHaveProperty("noteIds");
    });

    it("keeps the record when Reddit fails, so the undo can be retried", async () => {
        await world.hammer(BAN_AND_NOTE);
        world.reddit.unbanUser.mockRejectedValueOnce(new Error("boom"));
        world.reddit.deleteModNote.mockResolvedValueOnce(false);
        await (await world.openUndo()).submit();
        expect(world.toasts[world.toasts.length - 1]).toBe("Unbanned from 1 subreddit. Deleted 1 mod note");
        await (await world.openUndo()).submit({unbanUser: true});
        expect(world.banned.size).toBe(0);
        expect(world.notes.size).toBe(0);
    });

    it("does not record a ban that failed", async () => {
        world.reddit.banUser.mockRejectedValue(new Error("boom"));
        await world.hammer({banSubreddits: ""});
        expect(world.hashes["undo:t2_spammer"]).toBeUndefined();
    });

    it("explains when the account has been deleted", async () => {
        world.post.authorId = undefined;
        await app.menu["Undo BanHammer"](EVENT, {
            reddit: world.reddit,
            ui: {showToast: ({text}: any) => world.toasts.push(text)},
        });
        expect(world.toasts).toEqual(["This user's account has been deleted, so there is nothing to undo."]);
        expect(world.shown).toEqual([]);
    });
});
