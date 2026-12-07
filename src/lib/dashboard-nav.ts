import {
  Activity,
  BarChart3,
  Building2,
  Coins,
  FlagIcon,
  Gift,
  GraduationCap,
  HelpCircle,
  History,
  LayoutDashboard,
  Megaphone,
  MessageSquareText,
  Package,
  QrCode,
  Settings,
  ShieldCheck,
  Sparkles,
  BookOpen,
  Store,
  Ticket,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";

export type NavRole = "ADMIN" | "BRAND_ADMIN" | "CREATOR" | "USER";

export type NavItem = {
  title: string;
  url: string;
  icon: LucideIcon;
  /** One-click secondary destinations rendered under the parent item. */
  children?: NavItem[];
};

export type NavSet = { label: string; items: NavItem[] };

// Every role ends with the same account entry. /profile is the account page;
// /support is the shared help/contact page (outside the dashboard shell).
const account: NavItem = {
  title: "Account and Help",
  url: "/profile",
  icon: User,
  children: [{ title: "Help and support", url: "/support", icon: HelpCircle }],
};

// Creators, brands and administrators still hold a points account: keep it one click away
// under their account entry instead of dropping the link.
const accountWithPoints: NavItem = {
  ...account,
  children: [
    { title: "Points and Rewards", url: "/dashboard/points", icon: Coins },
    ...(account.children ?? []),
  ],
};

const overview: NavItem = {
  title: "Overview",
  url: "/dashboard",
  icon: LayoutDashboard,
};

const NAV_SETS: Record<NavRole, NavSet> = {
  USER: {
    label: "Menu",
    items: [
      { title: "Home", url: "/dashboard", icon: LayoutDashboard },
      { title: "My Learning", url: "/home", icon: GraduationCap },
      { title: "Points and Rewards", url: "/dashboard/points", icon: Coins },
      account,
    ],
  },
  CREATOR: {
    label: "Creator",
    items: [
      overview,
      {
        title: "Experiences",
        url: "/dashboard/creator/experiences",
        icon: Sparkles,
        children: [
          { title: "Courses", url: "/dashboard/creator/courses", icon: BookOpen },
          { title: "Posts", url: "/dashboard/creator/posts", icon: MessageSquareText },
        ],
      },
      { title: "Questions", url: "/dashboard/creator/qa", icon: HelpCircle },
      { title: "Analytics", url: "/dashboard/creator/analytics", icon: BarChart3 },
      accountWithPoints,
    ],
  },
  BRAND_ADMIN: {
    label: "Brand",
    items: [
      overview,
      {
        title: "Campaigns",
        url: "/dashboard/brand/campaigns",
        icon: Megaphone,
        children: [
          { title: "QR batches", url: "/dashboard/brand/qr-batches", icon: QrCode },
        ],
      },
      {
        // Provider-neutral entry point: a Commerce7 brand never sees a
        // "Shopify" item. /dashboard/brand/shopify stays reachable from here.
        title: "Commerce",
        url: "/dashboard/brand/commerce",
        icon: Store,
        children: [
          { title: "Products", url: "/dashboard/brand/products", icon: Package },
        ],
      },
      { title: "Rewards", url: "/dashboard/brand/rewards", icon: Gift },
      { title: "Analytics", url: "/dashboard/brand/analytics", icon: BarChart3 },
      { title: "Settings", url: "/dashboard/brand/profile", icon: Settings },
      accountWithPoints,
    ],
  },
  ADMIN: {
    label: "Admin",
    items: [
      overview,
      { title: "Approvals", url: "/dashboard/admin/approvals", icon: ShieldCheck },
      {
        title: "Accounts and Brands",
        url: "/admin/user-management",
        icon: Users,
        children: [
          { title: "Brands", url: "/dashboard/admin/brands", icon: Building2 },
        ],
      },
      { title: "Campaigns", url: "/dashboard/admin/campaigns", icon: FlagIcon },
      {
        title: "Operations",
        url: "/dashboard/admin/operations",
        icon: Activity,
        children: [
          { title: "Audit history", url: "/dashboard/admin/audit", icon: History },
          {
            title: "Legacy reward claims",
            url: "/dashboard/admin/legacy-claims",
            icon: Ticket,
          },
        ],
      },
      accountWithPoints,
    ],
  },
};

export function getNavSet(role: NavRole): NavSet {
  return NAV_SETS[role] ?? NAV_SETS.USER;
}

export function allNavSets(): Record<NavRole, NavSet> {
  return NAV_SETS;
}
