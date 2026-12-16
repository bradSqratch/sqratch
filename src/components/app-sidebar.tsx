"use client";

import { LogOut } from "lucide-react";
import { signOut, useSession } from "next-auth/react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarFooter,
  SidebarHeader,
} from "@/components/ui/sidebar";
import { NavUser } from "@/components/nav-user";
import { activeChildUrl, getNavSet, type NavItem, type NavRole } from "@/lib/dashboard-nav";
import { toast } from "sonner";

function isItemActive(pathname: string, url: string) {
  return (
    pathname === url || (url !== "/dashboard" && pathname.startsWith(`${url}/`))
  );
}

function Section({
  label,
  items,
}: {
  label: string;
  items: NavItem[];
}) {
  const pathname = usePathname();
  if (items.length === 0) return null;

  return (
    <SidebarGroup className="mt-4">
      <SidebarGroupLabel className="text-copy-70 text-xs font-semibold uppercase tracking-wider px-3 py-2">
        {label}
      </SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu className="space-y-1">
          {items.map((item) => {
            const isActive =
              isItemActive(pathname, item.url) ||
              (item.alsoActiveFor ?? []).some((url) => isItemActive(pathname, url));
            const currentChildUrl = item.children?.length
              ? activeChildUrl(pathname, item.children)
              : null;
            // Only the current destination is highlighted. A group whose child is current keeps
            // aria-current (it is an ancestor) and a quieter border, but not the active fill.
            const isAncestorOfCurrent = isActive && currentChildUrl !== null;

            return (
              <SidebarMenuItem key={item.title}>
                <SidebarMenuButton
                  asChild
                  isActive={isActive && !isAncestorOfCurrent}
                  data-ancestor={isAncestorOfCurrent ? "true" : undefined}
                  className="group rounded-lg border border-transparent data-[ancestor=true]:border-sidebar-border/60 text-copy-90 transition-[background-color,color,border-color,box-shadow] duration-200 hover:border-sidebar-border hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar data-[active=true]:border-sidebar-border motion-reduce:transition-none dark:hover:border-edge/20 dark:hover:bg-blue-950/10 dark:hover:backdrop-blur-sm dark:hover:shadow-lg dark:hover:shadow-blue-600/20"
                >
                  <Link
                    href={item.url}
                    aria-current={
                      isActive
                        ? pathname === item.url ? "page" : "location"
                        : undefined
                    }
                    className="flex items-center gap-3 px-3 py-2"
                  >
                    <item.icon className="w-5 h-5 transition-transform duration-200 dark:group-hover:scale-110 motion-reduce:transition-none motion-reduce:transform-none" />
                    <span className="font-medium">{item.title}</span>
                  </Link>
                </SidebarMenuButton>
                {item.children?.length ? (
                  <SidebarMenuSub>
                    {item.children.map((child) => {
                      const childActive = child.url === currentChildUrl;
                      return (
                        <SidebarMenuSubItem key={child.title}>
                          <SidebarMenuSubButton asChild isActive={childActive}>
                            <Link
                              href={child.url}
                              aria-current={
                                childActive
                                  ? pathname === child.url ? "page" : "location"
                                  : undefined
                              }
                            >
                              <child.icon />
                              <span>{child.title}</span>
                            </Link>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      );
                    })}
                  </SidebarMenuSub>
                ) : null}
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function AppSidebar() {
  const { data: session } = useSession();

  const role = (session?.user?.role ?? "USER") as NavRole;

  const navSet = getNavSet(role);

  const data = {
    user: {
      name: session?.user?.name || "Loading…",
      email: session?.user?.email || "",
      avatar: session?.user?.imageUrl || session?.user?.image || "/P_logo.png",
    },
  };

  const logout = async () => {
    try {
      await signOut({ callbackUrl: "/login" });
      toast.success("Logged out");
    } catch (error) {
      console.error("Error during logout:", error);
      toast.error("Error during logout", {
        description: "Failed to logout. Please try again.",
      });
    }
  };

  return (
    <Sidebar className="border-r border-sidebar-border bg-sidebar dark:bg-[#070A1A]/75 backdrop-blur-xl">
      <SidebarHeader className="text-ink bg-transparent rounded-lg mx-2 mt-2">
        <NavUser user={data.user} />
      </SidebarHeader>

      <SidebarContent className="text-ink bg-transparent px-2">
        <Section label={navSet.label} items={navSet.items} />
      </SidebarContent>

      <SidebarFooter className="text-ink bg-transparent px-2 pb-4">
        <SidebarMenu>
          <SidebarMenuItem key="logout">
            <SidebarMenuButton
              onClick={logout}
              className="group rounded-lg border border-transparent text-red-700 transition-[background-color,color,border-color,box-shadow] duration-200 hover:border-red-700/20 hover:bg-red-500/10 hover:text-red-900 focus-visible:ring-2 focus-visible:ring-sidebar-ring motion-reduce:transition-none dark:text-red-300 dark:hover:border-red-400/30 dark:hover:bg-red-500/20 dark:hover:text-red-100 dark:hover:backdrop-blur-sm dark:hover:shadow-lg dark:hover:shadow-red-500/20 cursor-pointer"
            >
              <LogOut className="w-5 h-5 transition-transform duration-200 dark:group-hover:scale-110 motion-reduce:transition-none motion-reduce:transform-none" />
              <span className="font-medium">Logout</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
