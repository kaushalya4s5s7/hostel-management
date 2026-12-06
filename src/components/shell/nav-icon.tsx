import {
  Activity,
  House,
  LayoutDashboard,
  ShieldCheck,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import type { NavIcon } from "./nav-items";

const ICONS: Readonly<Record<NavIcon, LucideIcon>> = {
  overview: LayoutDashboard,
  staff: UsersRound,
  activity: Activity,
  security: ShieldCheck,
  home: House,
  profile: UserRound,
};

/** A nav item's icon: decorative, the label always carries the meaning. */
export function NavItemIcon({ icon, className }: { icon: NavIcon; className?: string }) {
  const Icon = ICONS[icon];
  return <Icon aria-hidden="true" className={className} />;
}
