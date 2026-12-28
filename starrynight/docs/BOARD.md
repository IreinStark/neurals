# The board: pictures, styling, saving, accounts

Open `/boards` to create or join a board. Benchmarks are at `/benchmarks`.

| Task | How | Code |
| --- | --- | --- |
| Style an area (T4.3) | **Style area** (S), drag a box, pick a style. Or select objects and press **Style** | `canvas/StylePanel.tsx`, `canvas/regionStyle.ts` |
| Add a picture (T3.2) | **Picture**, or drop or paste one (PNG, JPG, WebP, up to 10 MB) | `canvas/assets.ts` |
| Save the board | **PNG**, **SVG**, **MP4** at the top right | `canvas/exporting.ts`, `canvas/svg.ts` |
| Accounts and passcodes (T2.2) | On when Supabase is configured (below) | `rooms/` |
| Benchmarks (T5.2) | `/benchmarks` | `benchmarks/` |

## Styling an area

The style model runs in the browser. Only the person styling sees the preview and its before/after
slider. **Add to board** places the result on top as an `image` node, with `styleId` and
`sourceNodeIds`; the originals stay underneath. Models run at up to 512 px on a GPU and 384 px without one.

## Pictures

- **Without Supabase** (local demo), a copy of at most 240 KB is stored in the shared document, so it
  reaches everyone through the sync server.
- **With Supabase**, files go to the private `board-assets` bucket. People in the room get signed links
  that expire after an hour.
- Boards never load a picture from any other address.

## Video

MP4 replays the board in the order it was drawn. Chrome and Safari record MP4. Firefox can only record
WebM, so there the file is a `.webm` and the app says so.

## Turning on accounts

Without these settings anyone with a board's link can open it. With them, people sign in, and the
database decides their role.

1. Create a Supabase project and run every file in `supabase/migrations/`, in order.
2. Web (`web/.env.local`, or Vercel): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Rebuild.
3. Sync server: `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The service role key bypasses all database
   rules: never put it in the web app or in Git.

Set 2 and 3 together. With only one of them, the board and the sync server disagree and nobody can connect.

## Benchmarks

The page reads the newest run of each kind from `backend/evaluation/results` when the site is built.
Commit a new results folder and rebuild to update it.
