import {
  Badge,
  Button,
  ScrollView,
  Switch,
  TextArea,
  TextInput,
  useMemo,
  useState,
  useStoredState,
  useTheme,
} from "@vaderjs/hollow";

interface Note {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  updatedAt: number;
}

const STARTER_NOTES: Note[] = [
  {
    id: "welcome",
    title: "Welcome to Notes",
    body: "This example app is a small desktop utility built with Hollow. Everything you type is saved with useStoredState, so your notes are still here after a restart. Create a note, pin it, search the list, then delete it.",
    pinned: true,
    updatedAt: 1767225600000,
  },
  {
    id: "shortcuts",
    title: "A few tips",
    body: "Click a note in the list to open it. The search box filters by title and body text. Pinned notes stay at the top, newest first. Changes save automatically as you type.",
    pinned: false,
    updatedAt: 1767139200000,
  },
  {
    id: "ideas",
    title: "Ideas for next week",
    body: [
      "1. Add tags to notes",
      "2. Group notes into folders",
      "3. Export every note as plain text",
      "4. Add a keyboard shortcut for a new note",
    ].join("\n"),
    pinned: false,
    updatedAt: 1767052800000,
  },
  {
    id: "reading",
    title: "Reading list",
    body: "The Hollow README roadmap, the component reference in docs/, and the guides page walkthrough of layout, CSS and paint.",
    pinned: false,
    updatedAt: 1766966400000,
  },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDay(timestamp: number): string {
  const date = new Date(timestamp);
  return MONTHS[date.getMonth()] + " " + date.getDate();
}

function nextNoteId(): string {
  return "note-" + Date.now().toString(36);
}

export function NotesApp() {
  const theme = useTheme();
  const colors = theme.colors;
  const [notes, setNotes] = useStoredState<Note[]>("example.notes.v1", STARTER_NOTES);
  const [selectedId, setSelectedId] = useState<string>("welcome");
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = notes.filter(
      (note) => !q || note.title.toLowerCase().includes(q) || note.body.toLowerCase().includes(q),
    );
    return filtered
      .slice()
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }, [notes, query]);

  const selected = notes.find((note) => note.id === selectedId) ?? visible[0] ?? null;
  const pinnedCount = notes.filter((note) => note.pinned).length;

  const createNote = () => {
    const id = nextNoteId();
    const created: Note = {
      id,
      title: "",
      body: "",
      pinned: false,
      updatedAt: Date.now(),
    };
    setNotes((previous) => [created, ...previous]);
    setSelectedId(id);
    setQuery("");
  };

  const updateSelected = (patch: Partial<Note>) => {
    if (!selected) return;
    const id = selected.id;
    setNotes((previous) =>
      previous.map((note) => (note.id === id ? { ...note, ...patch, updatedAt: Date.now() } : note)),
    );
  };

  const deleteSelected = () => {
    if (!selected) return;
    const id = selected.id;
    const remaining = notes.filter((note) => note.id !== id);
    const next = visible.find((note) => note.id !== id) ?? remaining[0] ?? null;
    setNotes(remaining);
    setSelectedId(next ? next.id : "");
  };

  return (
    <row
      style={{
        flexDirection: "row",
        height: 640,
        background: colors.background,
        color: colors.foreground,
      }}
    >
      {/* Sidebar: search, list and create */}
      <column style={{ flexDirection: "column", width: 300, height: 640, padding: 16, gap: 12 }}>
        <row style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <text style={{ fontSize: 18, fontWeight: 700, color: colors.foreground }}>Notes</text>
          <Badge variant="secondary">{notes.length + " notes"}</Badge>
        </row>

        <TextInput
          value={query}
          onChange={setQuery}
          width={268}
          placeholder="Search notes"
          aria-label="Search notes"
        />

        <ScrollView width={268} height={472}>
          <column style={{ flexDirection: "column", gap: 6, width: 256 }}>
            {visible.length === 0 ? (
              <text style={{ fontSize: 12, color: colors.mutedForeground, padding: 8 }}>
                No notes match your search.
              </text>
            ) : (
              visible.map((note) => {
                const active = selected !== null && note.id === selected.id;
                const preview = note.body.split("\n")[0].slice(0, 38);
                return (
                  <column
                    key={note.id}
                    onClick={() => setSelectedId(note.id)}
                    style={{
                      flexDirection: "column",
                      gap: 4,
                      padding: 10,
                      borderRadius: 8,
                      background: active ? colors.secondary : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <row style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <text style={{ fontSize: 13, fontWeight: 600, color: colors.foreground }}>
                        {note.title || "Untitled note"}
                      </text>
                      {note.pinned ? <text style={{ fontSize: 10, color: colors.mutedForeground }}>pinned</text> : null}
                    </row>
                    <text style={{ fontSize: 11, color: colors.mutedForeground }}>
                      {preview || "No additional text"}
                    </text>
                    <text style={{ fontSize: 10, color: colors.mutedForeground }}>{formatDay(note.updatedAt)}</text>
                  </column>
                );
              })
            )}
          </column>
        </ScrollView>

        <Button onClick={createNote} style={{ width: 268, height: 36 }}>
          New note
        </Button>
      </column>

      {/* Divider */}
      <column style={{ width: 1, height: 640, background: colors.border }} />

      {/* Editor */}
      {selected ? (
        <column style={{ flexDirection: "column", flex: 1, height: 640, padding: 24, gap: 12 }}>
          <TextInput
            value={selected.title}
            onChange={(value) => updateSelected({ title: value })}
            width={520}
            placeholder="Note title"
            aria-label="Note title"
          />

          <row style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
            <Switch
              checked={selected.pinned}
              onChange={(checked) => updateSelected({ pinned: checked })}
            >
              Pin note
            </Switch>
            <text style={{ fontSize: 11, color: colors.mutedForeground }}>
              {"Edited " + formatDay(selected.updatedAt)}
            </text>
          </row>

          <TextArea
            value={selected.body}
            onChange={(value) => updateSelected({ body: value })}
            width={520}
            height={380}
            placeholder="Write something..."
            aria-label="Note body"
          />

          <row style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", width: 520 }}>
            <text style={{ fontSize: 11, color: colors.mutedForeground }}>
              {"Changes save automatically - " + pinnedCount + " pinned"}
            </text>
            <Button variant="destructive" size="sm" onClick={deleteSelected}>
              Delete note
            </Button>
          </row>
        </column>
      ) : (
        <column
          style={{
            flexDirection: "column",
            flex: 1,
            height: 640,
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          }}
        >
          <text style={{ fontSize: 15, fontWeight: 600, color: colors.foreground }}>No note selected</text>
          <text style={{ fontSize: 12, color: colors.mutedForeground }}>
            Pick a note on the left or create a new one.
          </text>
        </column>
      )}
    </row>
  );
}
