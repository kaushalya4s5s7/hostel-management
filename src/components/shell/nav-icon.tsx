import {
  Activity,
  Building2,
  House,
  LayoutDashboard,
  Users,
  ShieldCheck,
  UserRound,
  UsersRound,
  Wrench,
  MessageSquareWarning,
  Receipt,
  Wallet,
  Megaphone,
  Inbox,
  ChartColumn,
  LogOut,
  FileUp,
  type LucideIcon,
} from "lucide-react";
import type { NavIcon } from "./nav-items";

const ICONS: Readonly<Record<NavIcon, LucideIcon>> = {
  overview: LayoutDashboard,
  properties: Building2,
  residents: Users,
  staff: UsersRound,
  activity: Activity,
  security: ShieldCheck,
  home: House,
  profile: UserRound,
  // feature 8 (maintenance)
  maintenance: Wrench,
  complaints: MessageSquareWarning,
  // billing
  billing: Receipt,
  payments: Wallet,
  // communications
  announcements: Megaphone,
  inbox: Inbox,
  // payments
  payments: Wallet,
  // dashboard-and-reports
  reports: ChartColumn,
  expenses: Wallet,
  // checkout-and-settlement
  checkout: LogOut,
  // bulk-import
  imports: FileUp,
};

/** A nav item's icon: decorative, the label always carries the meaning. */
export function NavItemIcon({ icon, className }: { icon: NavIcon; className?: string }) {
  const Icon = ICONS[icon];
  return <Icon aria-hidden="true" className={className} />;
}
