import { Ellipsis, House, Landmark, Send, Shield, Trophy } from "@lucide/svelte";
import type { Component } from "svelte";

export type Role = "player" | "admin";

export type NavTab = {
  href: string;
  label: string;
  icon: Component<{ size?: number }>;
};

const home: NavTab = { href: "/", label: "Home", icon: House };
const send: NavTab = { href: "/send", label: "Send", icon: Send };
const admin: NavTab = { href: "/admin", label: "Admin", icon: Shield };
const loans: NavTab = { href: "/loans", label: "Loans", icon: Landmark };
const challenges: NavTab = { href: "/challenges", label: "Challenges", icon: Trophy };
const more: NavTab = { href: "/more", label: "More", icon: Ellipsis };

/** Admins hold no chips, so Admin replaces Send. */
export const tabsFor = (role: Role): NavTab[] => [
  home,
  role === "admin" ? admin : send,
  loans,
  challenges,
  more,
];

/** `/` only matches exactly; other tabs match their whole subtree. */
export const isActive = (tab: NavTab, pathname: string): boolean =>
  tab.href === "/" ? pathname === "/" : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
