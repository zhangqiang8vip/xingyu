"use client";

import type { StudioProps } from "../studio-kit";
import { Ask } from "./ask";
import { Connections } from "./connections";
import { Assets } from "./assets";
import "./tools.css";

export default function Tools(props: StudioProps) {
  return <div className="xt" key={props.demo ? "sample" : props.user.id}>
    {props.view === "ask" ? <Ask {...props} /> :
      props.view === "connections" ? <Connections {...props} /> : <Assets {...props} />}
  </div>;
}
