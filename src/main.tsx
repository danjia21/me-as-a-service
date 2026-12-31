import "@fontsource-variable/manrope";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MeetingApp, RoomHeader } from "./meeting/app";
import { loadMeetingConfig } from "./meeting/config";

const element = document.getElementById("root");
if (!element) throw new Error("Missing app root.");
const root = createRoot(element);

async function openMeeting() {
  root.render(
    <>
      <RoomHeader />
      <main className="bootstrap" aria-busy="true">
        <p role="status">Opening the meeting room…</p>
      </main>
    </>,
  );
  try {
    const config = await loadMeetingConfig();
    root.render(
      <StrictMode>
        <MeetingApp config={config} />
      </StrictMode>,
    );
  } catch {
    root.render(
      <>
        <RoomHeader />
        <main className="bootstrap">
          <h1>The room is unavailable</h1>
          <button className="button primary" onClick={() => void openMeeting()}>
            Try again
          </button>
        </main>
      </>,
    );
  }
}

void openMeeting();
