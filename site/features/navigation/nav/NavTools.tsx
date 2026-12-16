import MotionModeToggle from "../MotionModeToggle";
import ReadingModeToggle from "../ReadingModeToggle";
import ThemeToggle from "../ThemeToggle";
import NavAccountButton from "./NavAccountButton";

/** Reading / motion / theme + account stay one control set; each surface only places this group. */
export default function NavTools() {
  return <div className="nav-tools">
    <ReadingModeToggle />
    <MotionModeToggle />
    <ThemeToggle />
    <NavAccountButton />
  </div>;
}
