# Comfy UI Web

A node-graph web frontend for [ComfyUI](https://github.com/comfyanonymous/ComfyUI), built with Vue 3, Vue Flow, and shadcn-vue. It installs as a PWA.

## Features

- Loads every node type, including custom nodes, from the server's `/object_info`
- Typed sockets (connections are checked by type), widgets for INT/FLOAT/STRING/BOOLEAN/COMBO, image upload for `LoadImage`, and seed "control after generate"
- Queue prompts with a batch count; live progress, sampler previews, per-node errors, and a results gallery
- Opens ComfyUI UI workflows (`.json`), API-format prompts, and ComfyUI PNGs with embedded metadata
- Saves and exports workflows (native format and API format), autosaves to localStorage
- Double-click the canvas for quick-add, drag nodes from the library, copy/paste, mute, collapse, rename, auto-arrange
- Installable PWA: the editor works offline (generating still needs a server)

## Running

```bash
npm install
npm run dev                                   # proxies /api to http://127.0.0.1:8188
COMFY_URL=http://192.168.1.20:8188 npm run dev  # different ComfyUI server
```

With the URL field blank, the app talks to its own origin's `/api`, which Vite proxies to ComfyUI in both `dev` and `preview`.
For a static deploy (`npm run build`, then serve `dist/`), either put a reverse proxy in front that forwards `/api` (including websockets) to ComfyUI, or enter the server URL in the app and start ComfyUI with `--enable-cors-header`.

## Collaboration

Click **Collaborate** in the toolbar, enter your name, and **Start a session** to get an invite link.
People who open the link join your canvas: edits, new nodes and connections sync live, and everyone's cursor is shown.

- Guests get the host's node list and graph, so they don't need their own ComfyUI.
- Anyone can press **Queue**, but every run executes on the host's ComfyUI server. Progress, previews, errors and result images stream to everyone.
- Connections are peer-to-peer over WebRTC ([PeerJS](https://peerjs.com)). The free public PeerJS server only introduces browsers to each other; graph data flows directly between them. Very strict networks that block peer-to-peer traffic may not be able to connect.
- Anyone with the invite link can join and edit, so share it only with people you trust. The host can remove people from the session.

## Hosted on GitHub Pages

Pushing a `v*` tag runs `.github/workflows/pages.yml`, which builds and deploys the app to GitHub Pages.
The hosted page has no `/api` proxy, so it connects straight to `http://127.0.0.1:8188` (you can change this in the server box).
Start ComfyUI with `--enable-cors-header` so it accepts requests from the page. Comfy Desktop uses port 8189.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl/⌘ + Enter | Queue prompt |
| Ctrl/⌘ + S / O | Save / open workflow |
| Ctrl/⌘ + C / V | Copy / paste selected nodes |
| Delete / Backspace | Delete selection |
| Double-click canvas | Quick-add node |
| Double-click node title | Rename node |

## Project layout

- `src/lib/api.js`: HTTP and websocket client for ComfyUI
- `src/lib/nodeDefs.js`: normalizes `/object_info` and socket type rules
- `src/lib/workflow.js`: converts between the graph and ComfyUI formats (API prompt, UI workflow, PNG metadata), plus layout
- `src/lib/store.js`: connection, execution state, queue
- `src/components/`: `ComfyNode`, `NodeSearch`, `OutputPanel`, `PwaPrompt`; `ui/` holds the shadcn-vue components

Add shadcn-vue components with `npx shadcn-vue@latest add <name>`. Regenerate the PWA icons from `public/logo.svg` with `npm run generate-pwa-assets`.
