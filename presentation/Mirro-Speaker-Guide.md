# Mirro | 20-minute presentation script

**Dipankar Saha · Round 2 technical walkthrough**

The time ranges include your live actions and pauses. Say the paragraphs in your own words. The **Show** lines are private stage directions. In PowerPoint, **Notes** are your reminders and **Sources** point to the evidence behind each slide. You can skip both headings when speaking.

## Before you share your screen

- Start the local app with `npm.cmd run gemini` for a configured Gemini demo, or use the local demo mode you have rehearsed. With evaluation enabled, run `node demo.mjs` in another terminal.
- Open the owner and editor views side by side. Keep the commenter and viewer tabs ready. Prepare a second, clean board for the diagram and open that board in two views too.
- Keep private links, keys and the terminal that printed them out of the screen share. Use a separate terminal for the benchmark. Check the provider label before saying which AI service produced a result.
- Rehearse the offline step once. In the editor tab only, open Chrome DevTools, choose Network and find the throttling menu. Leave it on No throttling until slide 6.

## 1. Mirro (0:00–0:45)

Good morning. I’m Dipankar Saha, and I built Mirro, a shared whiteboard with an AI facilitator.

Imagine we’ve just launched a product. I move a note about slow mobile search while a teammate rewrites it. Meanwhile, the AI is organizing our feedback. What should everyone see when those changes arrive?

I’ll use that note to show how Mirro handles collaboration, what happens if someone goes offline, and how we can undo an AI suggestion.

**Show** the owner and editor views of the same retrospective. Point to “Fix slow search on mobile.”

## 2. Which launch issues belong together? (0:45–2:30)

In a retrospective, the team looks back at a release and decides what to improve. Here we have six pieces of feedback. Slow mobile search and a slow dashboard both sound like performance problems. The checkout layout is a different kind of issue.

I can select these notes and ask the facilitator to group them. Watch what happens to the originals. Mirro adds headings and moves the existing notes under them. We can still edit each one or move it to a different group.

**Show** Shift-click on several notes, then **Facilitate → Cluster selected stickies**. Pause and point out one grouping the audience can assess. If the output differs from your prediction, explain whether you would change it.

I can also ask for a summary and next steps. The result appears on the board as a sticky note, so the team can correct it before agreeing on an action.

**Show** **Summarize & list actions** if time allows. Keep the mobile-search note in view.

## 3. A mention takes the owner back to the note (2:30–4:00)

A reviewer may have a question without needing permission to change the design. I’ll use the commenter role to ask the owner about this specific issue.

**Show** the commenter view. Select the search note, open **Comments** and post “@Owner Can we test search on a slower mobile connection?” Switch to the owner view, open the bell and click the new alert.

The owner lands on the exact note and sees the discussion. Opening the alert marks it as read. The inbox keeps the entry after a refresh, so someone who missed the popup can still find the conversation.

Owners manage access, editors change the canvas, commenters contribute to the discussion and viewers have read-only access. The server checks those permissions on requests.

**If asked about shared links**, explain that people using the same role link share its notification read state.

## 4. How an edit reaches the other browsers (4:00–6:00)

**Show** a move in the editor window. Ask the audience to watch the owner window. Return to the architecture diagram.

The editor’s browser draws the move immediately. That gives the person dragging the note instant feedback. The browser sends the changed fields to the Node.js server in a request to the sync endpoint.

The server checks access and records the accepted batch in SQLite. It then sends the change to connected browsers over an authenticated HTTP stream. Each browser merges the fields into its own copy and redraws the board.

The diagram shows two directions of communication. The browser sends edits with an HTTP POST. For updates coming back, the server keeps a connection open and sends one JSON message per line. That’s how the owner sees the change without refreshing.

**If asked why this matters**, explain that an edit can appear locally before the server acknowledges it. Point out the Saving and Live indicators.

## 5. What happens when two people edit one sticky? (6:00–8:00)

CRDT stands for conflict-free replicated data type. The property I need is that once every browser has received the same edits, each browser reaches the same result, even if the order differs.

Suppose the note starts at horizontal position 110. I move it to 325 while my teammate changes its wording to “Fix mobile search.” Mirro tracks position and text separately. The new position and the new wording both survive.

What if we both replace the wording? Each edit carries a Lamport counter, which is a logical sequence number, and an actor ID that identifies the writer. The higher counter wins. If both counters are 12 and the actor IDs are A and B, B wins because it sorts later. Every browser uses that rule.

The trade-off is that Mirro chooses one whole text value. It doesn’t combine individual characters from two competing rewrites.

**Show** a move and a text edit in separate views. Explain that the next demonstration deliberately separates the two browsers so the edits can happen independently.

## 6. How an open board recovers after a disconnect (8:00–9:30)

**Show** DevTools in the editor tab. Set **Network → Offline**. Keep the tab open. Move the search note there. In the online owner view, change its wording to “Test mobile search on a slow connection.”

The editor has a pending move that the owner hasn’t received. The owner has new wording that the editor hasn’t seen. Before I reconnect, what do you expect to happen?

**Show** the editor returning to **No throttling**. Wait for **Live**. Press **I** and check that pending edits reach zero.

The editor loads the latest server state, reapplies its pending move and sends it. Since the two edits affected different fields, both windows should now agree on the position and wording.

This works for an already open board. I keep the tab open until it reconnects. Offline comments and recovery after closing that tab are current limitations.

## 7. How SQLite rebuilds a board (9:30–11:30)

There are two reasons to recover a board. A server restart needs the latest state. A person may want to bring back an earlier version.

For a restart, think of a snapshot as a checkpoint. Imagine a new board has received 103 batches of edits. At batch 100, Mirro saves the board and the version stamp for each field. It clears the earlier log entries for that board in the same database transaction. On restart, it loads that snapshot and replays just batches 101, 102 and 103.

Those field stamps matter because the server still needs to recognize an old edit if a browser retries it after the restart.

**Show** **History → Save version** in the owner view. Remember the version’s time, then move one note to a visibly different location. Leave it there for the final demonstration.

This saved version is a checkpoint I chose. When I restore it later, Mirro will send new edits to everyone and keep the comments.

## 8. How AI edits stay synchronized and undoable (11:30–13:30)

**Show** the second board. Open **Facilitate**, enter “Design a URL shortener” and choose **Create diagram**. Point out the progress indicator and provider label.

The server sends this request to a worker thread so the main server can keep handling edits. The worker has a 60-second timeout and checks the response structure. The requesting browser needs to stay connected to receive the result.

The browser turns the components and relationships into editable objects and connectors. It submits them as one batch through the same sync path as a manual edit. That’s why another participant can see the result.

The requesting tab also remembers how to reverse the batch. When I undo, it checks which fields still have the expected version stamp. That helps avoid overwriting someone else’s later field edit. The reversal travels to everyone as another shared change.

**If asked about limits**, the undo history belongs to the requesting tab and clears on reload. Design critique creates comments separately. One-step canvas undo applies to generated board edits.

## 9. A generated diagram stays editable (13:30–15:30)

A URL shortener turns a long web address into a short link. In the example on this slide, the gateway receives a request, the service handles short codes and the cache can speed up repeated lookups.

**Show** the actual result. Name the components you can see. If they differ from the slide, explain that the slide shows the local demo example. Move a connected component and point out how the arrows follow.

Each component is a board object. That lets us discuss the design and revise it together. Watch the other browser while I undo.

**Show** one undo for the move, then a second undo for the generated diagram. Redo the diagram. Open **•••** and show the SVG and PDF export options.

The first undo reversed my manual move. The second reversed the whole generation because Mirro grouped those objects into one edit. We can export a vector SVG for a design document or a PDF for review.

**If the provider is unavailable**, show the retry option. Use the screenshot to explain the workflow or identify local demo mode clearly if you switch to it.

## 10. How quickly can six editors start working? (15:30–17:30)

**Show** a separate terminal and run `npm.cmd run benchmark -- --clients=6` against the local evaluation server. Point to the editable time for each browser.

My test starts when a browser opens a board with 2,000 objects. It stops when that browser can open a sticky for editing. That measures when someone can actually start working.

In the dedicated local run on this slide, all six browser sessions reached that point in 752 to 800 milliseconds. In a separate, broader test, four of the six sessions took about three seconds. So the dedicated run met the two-second target, and the broader run showed that timing can vary.

Mirro reuses drawing instructions for unchanged objects and loads PDF generation code when someone chooses that export. To understand the timing difference, I’d repeat both tests under the same conditions and measure the hosted site separately.

**Use today’s actual numbers** if you run the benchmark live. These figures measure startup time. Smooth panning and zooming require a separate frame-rate test.

## 11. What the live walkthrough demonstrates (17:30–20:00)

**Show** the original retrospective in the owner and editor views. Open **History**, choose the version saved on slide 7 and confirm the restore on the demo board. Reopen the note’s discussion.

The note has returned to its saved position and the discussion is still here. Compare that with the diagram undo. Undo reversed one action from my tab. Restore brought a saved version of the board back for everyone.

Let’s return to my opening question. If I move a note and a teammate rewrites it, both edits can survive because they affect different fields. If we change the same field, we have a predictable rule for resolving it. And when AI contributes to the canvas, the team can inspect and reverse its work.

Thank you. I’m happy to take questions or walk through any part of the implementation.

**Pause for questions.** If the audience asks about scaling, explain that a single Node.js process currently manages live rooms. Running multiple instances would require a way to share events across instances and coordinate access to persistent data.

---

## Quick answers for the interview

**How do you resolve simultaneous edits?** Each field has its own version stamp. Different fields merge independently. For the same field, the higher Lamport counter wins, then the actor ID breaks a tie. Two competing text edits resolve to one complete string.

**How do you recover from a restart?** SQLite records each batch. Every 100 batches, Mirro creates a snapshot including field stamps and clears that board’s earlier log in one transaction. Restart loads the snapshot and replays newer batches in order.

**How can users undo AI work?** The requesting browser submits generated canvas objects as one normal edit batch. It records the inverse and checks field stamps before applying it. Undo sends the reversal to all connected clients.

## Where to look if the panel asks for evidence

- **Conflict resolution:** `public/model.js` and the duplicate and reordered delivery test in `mirro.test.mjs`.
- **Storage and restart:** `server.mjs` and the restart and restore test in `mirro.test.mjs`.
- **AI and undo:** `ai.mjs` for provider handling, `public/app.js` for applying results and undo, and `public/drawing.js` for diagram layout.
- **Browser behavior and timing:** `smoke.mjs`, `features.mjs` and `benchmark.mjs`. Keep the performance results from separate runs distinct.
