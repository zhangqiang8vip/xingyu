"use client";

import type { StudioProps } from "../studio-kit";
import { Team } from "./team";
import { Inbox } from "./inbox";
import { Settings } from "./settings";
import "./community.css";

export default function Community(props: StudioProps) {
  return <div className="cm-shell st-stack" key={props.view + ":" + (props.demo ? "preview" : props.user.id)}>
    {props.view === "team" ? <Team {...props} /> : props.view === "notifications" ? <Inbox {...props} /> : <Settings {...props} />}
  </div>;
}
