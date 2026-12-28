"use client";

import DemoBar from "./_demo/DemoBar";
import DemoRoleMenu from "./_demo/DemoRoleMenu";
import { Suspense, createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { dashboardTitle } from "@/lib/roles";
import { homeFor } from "@/lib/roleHome";
import { CARRIED } from "./_filters/useHrFilters";
import { usePathname, useRouter } from "next/navigation";
import Bell from "./_notifications/Bell";
import TopBar from "./_shell/TopBar";
import ChatDrawer, { ChatDrawerContext } from "./_chat/ChatDrawer";
import { pageTitle } from "./_shell/pageTitle";
import { isNavActive } from "./_shell/navActive";
import SearchBridge from "./_shell/SearchBridge";
import { NotificationsProvider } from "./_notifications/NotificationsContext";
import { ThemeProvider } from "./_theme/ThemeContext";
import { ThemeIconButton, ThemeRow } from "./_theme/ThemeToggle";
import { resetTheme } from "@/lib/theme";
import Link from "next/link";
import Avatar from "./_photos/Avatar";
import { apiGet, apiPost, clearToken, getToken } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { desktopAlert, ping } from "@/lib/chatAlert";
import { setPlatformTimezone } from "@/lib/time";
import { useBackupPoll } from "@/lib/usePoll";

export type Me = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
  employeeCode: string | null;
  designation: string | null;
  photoAt?: string | null;
  trackerAccessEnabled: boolean;
  /** Company owner (Admin with the all-companies grant): owes no personal documents. Decided by the server. */
  documentsExempt?: boolean;
  /** Productivity Supervisor: stays an EMPLOYEE for everything personal and gets a read-only monitoring view on top. Decided by the server. */
  supervisor?: boolean;
    mustChangePassword?: boolean;
  platform: { id: string; name: string; slug: string; timezone?: string };
};

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext);

// ---------------------------------------------------------------------------
// ICONS
// Inline SVG rather than an icon package: no dependency to install, no
// version to break, and they inherit colour from the link they sit in.
// ---------------------------------------------------------------------------
type IconProps = { className?: string };
const I = {
  bell: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M10 2.8a4.7 4.7 0 0 0-4.7 4.7c0 4.4-1.8 5.6-1.8 5.6h13s-1.8-1.2-1.8-5.6A4.7 4.7 0 0 0 10 2.8Z" />
      <path d="M8.3 15.8a1.8 1.8 0 0 0 3.4 0" />
    </svg>
  ),
  grid: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <rect x="3" y="3" width="6" height="6" rx="1.4" />
      <rect x="11" y="3" width="6" height="6" rx="1.4" />
      <rect x="3" y="11" width="6" height="6" rx="1.4" />
      <rect x="11" y="11" width="6" height="6" rx="1.4" />
    </svg>
  ),
  today: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6.5V10l2.5 1.8" strokeLinecap="round" />
    </svg>
  ),
  tasks: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <path d="M3 5.5 4.6 7 7.5 4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 12.5 4.6 14l2.9-3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.5 5.5H17M10.5 12.5H17" strokeLinecap="round" />
    </svg>
  ),
  history: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <path d="M3.2 8a7 7 0 1 1 1.3 5.4" strokeLinecap="round" />
      <path d="M3 4v4h4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10 7v3.2l2.3 1.5" strokeLinecap="round" />
    </svg>
  ),
  ticket: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <path d="M3 7.5a1.5 1.5 0 0 0 0 5V15a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2.5a1.5 1.5 0 0 1 0-5V5a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1z" />
      <path d="M10 7v6" strokeDasharray="1.5 2" strokeLinecap="round" />
    </svg>
  ),
  payslip: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <path d="M5 2.5h10a1 1 0 0 1 1 1v13l-2.3-1.4-1.9 1.4-1.8-1.4-1.9 1.4L6 15.1 4 16.5v-13a1 1 0 0 1 1-1z" />
      <path d="M7.5 7h5M7.5 10h3" strokeLinecap="round" />
    </svg>
  ),
  approvals: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <path d="M4 10.5 8 14.5 16 5.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  team: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <circle cx="7.5" cy="7" r="2.6" />
      <path d="M2.6 16c0-2.6 2.2-4.3 4.9-4.3s4.9 1.7 4.9 4.3" strokeLinecap="round" />
      <path d="M13.4 5.1a2.4 2.4 0 0 1 0 4.4M14.6 11.9c1.6.5 2.8 1.9 2.8 4.1" strokeLinecap="round" />
    </svg>
  ),
  reports: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <path d="M3 17h14" strokeLinecap="round" />
      <path d="M5.5 17V9M10 17V4.5M14.5 17v-5.5" strokeLinecap="round" />
    </svg>
  ),
  holidays: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <rect x="3" y="4.5" width="14" height="12" rx="1.6" />
      <path d="M3 8.5h14M7 3v3M13 3v3" strokeLinecap="round" />
      <circle cx="10" cy="12.5" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  ),
  payroll: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <rect x="2.5" y="5.5" width="15" height="10" rx="1.6" />
      <circle cx="10" cy="10.5" r="2.2" />
      <path d="M5 10.5h.01M15 10.5h.01" strokeLinecap="round" />
    </svg>
  ),
  edit: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M3.5 16.5h3l9-9a2.1 2.1 0 0 0-3-3l-9 9v3Z" />
      <path d="M11 6l3 3" />
    </svg>
  ),
  shield: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M10 2.8 4 5v4.6c0 3.6 2.4 6 6 7.6 3.6-1.6 6-4 6-7.6V5l-6-2.2Z" />
      <path d="m7.4 10 1.8 1.8 3.4-3.6" />
    </svg>
  ),
  folder: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M2.8 6.2a1.6 1.6 0 0 1 1.6-1.6h3.2l1.6 1.8h5.6a1.6 1.6 0 0 1 1.6 1.6v6.2a1.6 1.6 0 0 1-1.6 1.6H4.4a1.6 1.6 0 0 1-1.6-1.6V6.2Z" />
    </svg>
  ),
  user: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <circle cx="10" cy="7" r="3" />
      <path d="M4 16.5c.4-2.9 2.8-4.5 6-4.5s5.6 1.6 6 4.5" />
    </svg>
  ),
  mail: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <rect x="2.8" y="4.5" width="14.4" height="11" rx="1.8" />
      <path d="m3.4 6 6.6 5 6.6-5" />
    </svg>
  ),
  video: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <rect x="2.5" y="5.5" width="10" height="9" rx="1.8" />
      <path d="m12.5 9 5-2.6v7.2L12.5 11" />
    </svg>
  ),
  chat: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-3.5 3v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1Z" />
      <path d="M6.5 8h7M6.5 10.8h4.5" />
    </svg>
  ),
  huddle: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <circle cx="10" cy="5.5" r="2" />
      <circle cx="4.6" cy="13.4" r="1.9" />
      <circle cx="15.4" cy="13.4" r="1.9" />
      <path d="M8.3 7.2 5.6 11.6M11.7 7.2l2.7 4.4M6.6 15.4h6.8" />
    </svg>
  ),
  building: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <rect x="4.2" y="2.8" width="11.6" height="14.4" rx="1.4" />
      <path d="M7.5 6.5h.01M10 6.5h.01M12.5 6.5h.01M7.5 9.5h.01M10 9.5h.01M12.5 9.5h.01M8.5 17.2v-3.2h3v3.2" />
    </svg>
  ),
  list: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M6.5 5.5h10M6.5 10h10M6.5 14.5h10" />
      <path d="M3.4 5.5h.01M3.4 10h.01M3.4 14.5h.01" />
    </svg>
  ),
  receipt: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M5 2.8h10v14.4l-2.5-1.5-2.5 1.5-2.5-1.5L5 17.2V2.8Z" />
      <path d="M7.8 7h4.4M7.8 10.2h4.4" />
    </svg>
  ),
  trend: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="m2.8 14 4.4-4.6 3 3L17 5.4" />
      <path d="M12.6 5.4H17V9.8" />
    </svg>
  ),
  userplus: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <circle cx="8" cy="7" r="2.8" />
      <path d="M2.8 16.5c.4-2.9 2.4-4.4 5.2-4.4" />
      <path d="M15 8v5M12.5 10.5h5" />
    </svg>
  ),
  pulse: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M2.5 10h3.2l2-5.2 3.4 10.4 2.2-5.2h4.2" />
    </svg>
  ),
  lock: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
      <rect x="3.8" y="8.6" width="12.4" height="8.6" rx="2" />
      <path d="M6.6 8.6V6.4a3.4 3.4 0 0 1 6.8 0v2.2" />
      <circle cx="10" cy="12.2" r="1.15" />
      <path d="M10 13.3v1.7" />
    </svg>
  ),
  admin: (p: IconProps) => (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...p}>
      <circle cx="10" cy="10" r="2.4" />
      <path d="M10 2.6v2M10 15.4v2M4.8 4.8l1.4 1.4M13.8 13.8l1.4 1.4M2.6 10h2M15.4 10h2M4.8 15.2l1.4-1.4M13.8 6.2l1.4-1.4" strokeLinecap="round" />
    </svg>
  ),
};

type NavItem = {
  href: string;
  label: string;
  ready: boolean;
  roles?: string[];
  // Hidden for these roles. HR and Admin get the HR dashboard at /dashboard,
  // so the "Today" entry that other roles see is replaced for them.
  notRoles?: string[];
  // A live count shown beside the label (HR: requests waiting for a decision).
  badge?: "queries" | "chat";
  // Shown only to the one person the server says may use CRM Reports (GET /crm-reports/access). Not a role rule.
  crmOnly?: boolean;
  icon: (p: IconProps) => React.ReactElement;
};

// Grouped, because eleven flat links is a list to read rather than a menu to
// scan. "Me" is my own day, "My team" is other people, "Setup" is config
// that HR touches once a month.
// The HR pages that understand the shared company / project / manager filters. Moving between two of them keeps the choice.
const CARRY_PAGES = new Set(["/dashboard/supervisor/employees", "/dashboard/team-attendance", "/dashboard/attendance-calendar", "/dashboard/employees", "/dashboard/employee-overview", "/dashboard/organization-hierarchy", "/dashboard/reports", "/dashboard/leave", "/dashboard/approvals"]);

const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "Main",
    items: [
      // ---- ADMIN: the owner control panel (owner-level modules first; the pages are the existing ones, nothing is duplicated) ----
      { href: "/dashboard/admin", label: "Owner Dashboard", ready: true, roles: ["ADMIN"], icon: I.grid },
      { href: "/dashboard/employees", label: "User Management", ready: true, roles: ["ADMIN"], icon: I.team },
      // One section for Company Management, Organization Hierarchy and Project Management (three tabs, three addresses under /dashboard/organization).
      { href: "/dashboard/organization/company", label: "Organization Management", ready: true, roles: ["ADMIN"], icon: I.building },
      { href: "/dashboard/employee-overview", label: "Employee Overview", ready: true, roles: ["ADMIN"], icon: I.list },
      { href: "/dashboard/team-attendance", label: "Attendance", ready: true, roles: ["ADMIN"], icon: I.pulse },
      { href: "/dashboard/break-management", label: "Break Management", ready: true, roles: ["ADMIN"], icon: I.pulse },
      { href: "/dashboard/leave", label: "Leave Oversight", ready: true, roles: ["ADMIN"], icon: I.holidays },
      { href: "/dashboard/approvals", label: "Task Monitoring", ready: true, roles: ["ADMIN"], icon: I.approvals },
      { href: "/dashboard/meetings", label: "Team Meet", ready: true, roles: ["ADMIN"], icon: I.huddle },
      { href: "/dashboard/reports?tab=productivity", label: "Productivity", ready: true, roles: ["ADMIN"], icon: I.trend },
      { href: "/dashboard/documents", label: "Employee Documents", ready: true, roles: ["ADMIN"], icon: I.folder },
      { href: "/dashboard/reports", label: "Reports & Analytics", ready: true, roles: ["ADMIN"], icon: I.reports },
      { href: "/dashboard/approval-centre", label: "Approval Centre", ready: true, roles: ["ADMIN"], icon: I.approvals },
      // ---- HR: daily HR operations ----
      { href: "/dashboard/hr", label: "HR Dashboard", ready: true, roles: ["HR"], icon: I.grid },
      { href: "/dashboard/employees", label: "Employees", ready: true, roles: ["HR"], icon: I.team },
      { href: "/dashboard/documents", label: "Employee Documents", ready: true, roles: ["HR"], icon: I.folder },
      { href: "/dashboard/team-attendance", label: "Attendance", ready: true, roles: ["HR"], icon: I.pulse },
      { href: "/dashboard/attendance-calendar", label: "Calendar", ready: true, roles: ["HR"], icon: I.holidays },
      { href: "/dashboard/leave", label: "Leave Management", ready: true, roles: ["HR"], icon: I.holidays },
      { href: "/dashboard/payroll", label: "Payroll", ready: true, roles: ["HR"], icon: I.payroll },
      // HR: task figures and performance. An HR person who is someone's reporting manager approves that person's tasks in Daily Tasks > Employee submitted tasks.
      { href: "/dashboard/approvals", label: "Tasks & Performance", ready: true, roles: ["HR"], icon: I.approvals },
      // ---- Manager and Employee ----
      { href: "/dashboard/manager", label: "Today", ready: true, roles: ["MANAGER"], icon: I.today },
      { href: "/dashboard/employee", label: "Today", ready: true, roles: ["EMPLOYEE"], icon: I.today },
      { href: "/dashboard/attendance-calendar", label: "My Calendar", ready: true, roles: ["EMPLOYEE"], icon: I.holidays },
      { href: "/dashboard/team-attendance", label: "Attendance", ready: true, roles: ["MANAGER"], icon: I.pulse },
      { href: "/dashboard/attendance-calendar", label: "Calendar", ready: true, roles: ["MANAGER"], icon: I.holidays },
      { href: "/dashboard/approvals", label: "Tasks & Performance", ready: true, roles: ["MANAGER"], icon: I.approvals },
      // HR and Manager
      { href: "/dashboard/queries", label: "Query Desk", ready: true, roles: ["MANAGER", "HR", "ADMIN"], badge: "queries", icon: I.ticket },
      { href: "/dashboard/reports", label: "Reports & Analytics", ready: true, roles: ["MANAGER", "HR"], icon: I.reports },
      { href: "/dashboard/reports", label: "My Report", ready: true, roles: ["EMPLOYEE"], icon: I.reports },
    ],
  },
  {
    title: "Me",
    items: [
      { href: "/dashboard/today", label: "Productivity Tracker", ready: true, roles: ["HR"], icon: I.today },
      { href: "/dashboard/tasks", label: "Daily Tasks", ready: true, icon: I.tasks },
      { href: "/dashboard/history", label: "My History", ready: true, notRoles: ["ADMIN"], icon: I.history },
      { href: "/dashboard/my-performance", label: "My performance", ready: true, roles: ["MANAGER"], icon: I.trend },
      { href: "/dashboard/chat", label: "Chat", ready: true, badge: "chat", icon: I.chat },
      { href: "/dashboard/notifications", label: "Notifications", ready: true, icon: I.bell },
      { href: "/dashboard/my-login-activity", label: "My Login Activity", ready: true, icon: I.shield },
      { href: "/dashboard/leave", label: "Leave", ready: true, notRoles: ["HR", "ADMIN"], icon: I.holidays },
      { href: "/dashboard/holidays", label: "Holidays", ready: true, notRoles: ["HR", "ADMIN"], icon: I.holidays },
      { href: "/dashboard/meetings", label: "Team Huddle", ready: true, notRoles: ["ADMIN"], icon: I.huddle },
      { href: "/dashboard/policies", label: "Policies", ready: true, notRoles: ["ADMIN"], icon: I.shield },
      { href: "/dashboard/payslips", label: "My Payslips", ready: true, notRoles: ["ADMIN"], icon: I.receipt },
      { href: "/dashboard/queries", label: "Query Desk", ready: true, notRoles: ["MANAGER", "HR", "ADMIN"], badge: "queries", icon: I.ticket },
      { href: "/dashboard/talk-to-management", label: "Talk to Management", ready: true, roles: ["EMPLOYEE", "MANAGER", "HR"], icon: I.lock },
      { href: "/dashboard/talk-to-management", label: "Suggestion Box", ready: true, roles: ["ADMIN"], icon: I.mail },
      { href: "/change-password", label: "Change password", ready: true, icon: I.lock },
    ],
  },
  {
    // Hiring is HR's work: joiners and offer letters. Admin reaches them by address if ever needed; they are not in the owner menu.
    title: "Hiring",
    items: [
      { href: "/dashboard/candidates", label: "Recruitment / Joiners", ready: true, roles: ["HR"], icon: I.userplus },
      { href: "/dashboard/offers", label: "Offer Letters", ready: true, roles: ["HR"], icon: I.mail },
    ],
  },
  {
    title: "Settings",
    items: [
      // Admin only: organisation-wide controls. HR has none of these.
      { href: "/dashboard/crm-reports", label: "CRM Reports", ready: true, crmOnly: true, icon: I.reports },
      { href: "/dashboard/audit-logs", label: "Audit Logs", ready: true, roles: ["ADMIN"], icon: I.list },
      { href: "/dashboard/login-activity", label: "Login Activity", ready: true, roles: ["ADMIN", "HR"], icon: I.shield },
      { href: "/dashboard/holidays", label: "Holidays", ready: true, roles: ["HR", "ADMIN"], icon: I.holidays },
    ],
  },
];

// The Productivity Supervisor's own menu (instead of the Employee menu): my own work first, then read-only monitoring of everyone.
// The Recruit CRM sidebar: shown instead of the HRMS menu while a /dashboard/recruit page is open. HR sees everything, a recruiter only their own list.
const CRM_HR_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "Recruit CRM",
    items: [
      { href: "/dashboard/recruit", label: "Recruit Dashboard", ready: true, icon: I.grid },
      { href: "/dashboard/recruit/candidates", label: "Candidates", ready: true, icon: I.team },
      { href: "/dashboard/recruit/jobs", label: "Job Roles", ready: true, icon: I.list },
      { href: "/dashboard/recruit/recruiters", label: "Recruiters", ready: true, icon: I.userplus },
      { href: "/dashboard/recruit/templates", label: "Email Templates", ready: true, icon: I.mail },
    ],
  },
];
const CRM_RECRUITER_GROUPS: { title: string; items: NavItem[] }[] = [
  { title: "Recruit CRM", items: [{ href: "/dashboard/recruit/candidates", label: "My Candidates", ready: true, icon: I.team }] },
];

const SUPERVISOR_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "My Workspace",
    items: [
      { href: "/dashboard/employee", label: "Clock In / Clock Out", ready: true, icon: I.today },
      { href: "/dashboard/attendance-calendar", label: "My Attendance", ready: true, icon: I.holidays },
      { href: "/dashboard/tasks", label: "My Daily Tasks", ready: true, icon: I.tasks },
      { href: "/dashboard/leave", label: "My Leave", ready: true, icon: I.holidays },
      { href: "/dashboard/meetings", label: "Meetings", ready: true, icon: I.huddle },
      { href: "/dashboard/my-login-activity", label: "My Login Activity", ready: true, icon: I.shield },
    ],
  },
  {
    title: "Organization Monitoring",
    items: [
      { href: "/dashboard/supervisor", label: "Supervisor Dashboard", ready: true, icon: I.grid },
      { href: "/dashboard/supervisor/employees", label: "All Employees", ready: true, icon: I.team },
      { href: "/dashboard/reports?tab=productivity", label: "Productivity Tracker", ready: true, icon: I.trend },
      { href: "/dashboard/approvals", label: "Tasks & Performance", ready: true, icon: I.approvals },
      { href: "/dashboard/reports", label: "Reports & Analytics", ready: true, icon: I.reports },
    ],
  },
];
const SUPERVISOR_ITEMS = SUPERVISOR_GROUPS.flatMap((g) => g.items);

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // The page's own ?query, reported by <SearchBridge/>, so a shortcut item (Productivity = Reports > Task productivity) lights up correctly.
  const [navSearch, setNavSearch] = useState("");
  const onNavSearch = useCallback((s: string) => setNavSearch(s), []);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  // Desktop sidebar: expanded (full labels) or collapsed (icon rail). Remembered in this browser only; the phone drawer is always expanded.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return typeof window !== "undefined" && localStorage.getItem("hrms-sidebar") === "collapsed";
    } catch {
      return false; // storage blocked: stay expanded
    }
  });
  const toggleSidebar = () =>
    setCollapsed((v) => {
      const next = !v;
      try {
        localStorage.setItem("hrms-sidebar", next ? "collapsed" : "open");
      } catch {
        /* storage blocked: the choice just is not remembered */
      }
      return next;
    });
  const [crmAllowed, setCrmAllowed] = useState(false);
  // Recruit CRM: who may use it (HR and recruiters HR added). The server decides; this only decides whether to show the switch.
  const [recruit, setRecruit] = useState<{ allowed: boolean; isHr: boolean } | null>(null);
  const [pendingQueries, setPendingQueries] = useState(0);
  const [chatUnread, setChatUnread] = useState(0);
  // The chat drawer (opened from the header icon, the sidebar item, a desktop alert or the old /dashboard/chat address).
  const [chatOpen, setChatOpen] = useState(false);
  const [chatActive, setChatActive] = useState<string | null>(null);
  const openChat = useCallback((id?: string | null) => { if (id !== undefined) setChatActive(id); setChatOpen(true); }, []);
  const closeChat = useCallback(() => setChatOpen(false), []);
  const lastChatUnread = useRef<number | null>(null); // null until the first count, so opening the app never pings

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
        apiGet<Me>("/auth/me")
      .then((m) => {
        // Nobody gets into the app on a password HR chose for them.
        if (m.mustChangePassword) {
          router.replace("/change-password");
          return;
        }
        // Until HR has approved their papers there is no tracker to show. A
        // locked clock reading 00:00:00 tells a new joiner nothing; the list
        // of documents they owe tells them exactly what to do next.
        if (!m.trackerAccessEnabled) {
          router.replace("/onboarding");
          return;
        }
        setPlatformTimezone(m.platform.timezone);
        setMe(m);
      })
      .catch((err) => setError(err.message));

  }, [router]);

  // The tab shows the page you are on, under the product name.
  // Same rule as the header (pageTitle). Next puts its own default title back after an in-app navigation, so the title is kept while this page is shown.
  useEffect(() => {
    const role = me?.role ?? "";
    if (!role) {
      document.title = "Avatar HRMS";
      return;
    }
    const home = pathname === homeFor(role, me?.supervisor) ? (dashboardTitle(role, me?.supervisor) ?? "Today") : null;
    const name = pathname === "/dashboard/attendance-calendar" ? (me?.supervisor ? "My Attendance" : "Attendance Calendar") : pageTitle(me?.supervisor ? SUPERVISOR_ITEMS : GROUPS.flatMap((g) => g.items), pathname, role, home);
    const full = `${name} | Avatar HRMS`;
    const apply = () => {
      if (document.title !== full) document.title = full;
    };
    apply();
    // The Today pages (the clock) write their own live title (a break / huddle timer in the tab strip); the title is set once there and never enforced.
    if (pathname === "/dashboard/today" || pathname === "/dashboard/employee" || pathname === "/dashboard/manager") return;
    // Watch the whole <head>: Next may replace the <title> element itself, not just its text.
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, characterData: true, subtree: true });
    return () => watch.disconnect();
  }, [pathname, me?.role, me?.supervisor]);

  // CRM Reports: the server decides (one exact user id). Anything but a clear yes keeps the item hidden.
  const meId = me?.id;
  useEffect(() => {
    if (!meId) return;
    apiGet<{ allowed: boolean }>("/crm-reports/access")
      .then((r) => setCrmAllowed(r.allowed === true))
      .catch(() => setCrmAllowed(false));
  }, [meId]);

  useEffect(() => {
    if (!meId) return;
    apiGet<{ allowed: boolean; isHr: boolean }>("/recruit/me")
      .then((r) => setRecruit({ allowed: r.allowed === true, isHr: r.isHr === true }))
      .catch(() => setRecruit(null));
  }, [meId]);

  // Query Desk / Complaint Centre: how many items are waiting for this person (queries to answer, corrections to decide, information asked of them).
  // Refreshed on a new notification and on every page change; polled only while the live connection is down.
  const hasMe = !!me;
  const loadBadge = () => {
    if (!hasMe) return;
    apiGet<{ badge: number }>("/queries/counts")
      .then((r) => setPendingQueries(r.badge))
      .catch(() => undefined);
  };
  useEffect(() => {
    loadBadge();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMe, pathname]);
  const { connected: badgeLive } = useRealtime(["notifications:changed"], loadBadge);
  useBackupPoll(loadBadge, 60_000, badgeLive, { enabled: hasMe });

  // Chat: unread messages across all conversations. Refreshed the moment the server says a conversation changed, and on focus.
  const loadChatUnread = () => {
    if (!hasMe) return;
    apiGet<{ unread: number }>("/chat/unread")
      .then((r) => {
        // More unread than a moment ago = a message just arrived: ping (and a desktop popup if this tab is in the background).
        if (lastChatUnread.current !== null && r.unread > lastChatUnread.current) {
          ping();
          desktopAlert(() => openChat());
        }
        lastChatUnread.current = r.unread;
        setChatUnread(r.unread);
      })
      .catch(() => undefined);
  };
  const { connected: chatLive } = useRealtime(["chat:changed"], loadChatUnread);
  useEffect(() => {
    if (!hasMe) return;
    loadChatUnread();
    // no timer while the live connection is up: the chat:changed signal and focus cover it
    const timer = chatLive ? null : setInterval(loadChatUnread, 30_000);
    window.addEventListener("focus", loadChatUnread);
    return () => {
      if (timer) clearInterval(timer);
      window.removeEventListener("focus", loadChatUnread);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMe, chatLive]);

  // Close the mobile drawer on navigation, otherwise it covers the page you
  // just asked for.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // The drawer must also close when the item tapped is the page you are ALREADY on (My Profile from My Profile, a profile tab, Daily Tasks from Daily
  // Tasks): the address does not change then, so the effect above never runs and the menu stayed open over the whole screen with the page dimmed behind
  // it. So it also closes on Escape, and when the screen becomes wide enough for the permanent sidebar (a turned phone, a resized window).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const wide = window.matchMedia("(min-width: 1024px)");
    const onWide = () => { if (wide.matches) setOpen(false); };
    window.addEventListener("keydown", onKey);
    wide.addEventListener("change", onWide);
    return () => { window.removeEventListener("keydown", onKey); wide.removeEventListener("change", onWide); };
  }, [open]);

  async function signOut() {
    // Tell the server this sign-in is ending (it stamps the logout time in the login history). Best effort: a slow or failed call never stops the sign-out.
    try {
      await Promise.race([apiPost("/auth/logout"), new Promise((resolve) => setTimeout(resolve, 1500))]);
    } catch { /* signing out still happens */ }
    clearToken();
    resetTheme(); // the next person on this computer starts in light until their own choice loads
    router.replace("/login");
  }

  if (error) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-[var(--background)] p-6">
        <div className="w-full max-w-sm rounded-2xl bg-white p-8 text-center shadow-[var(--shadow-lift)]">
          <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-red-50">
            <svg viewBox="0 0 20 20" className="h-5 w-5 text-red-500" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M10 6.5v5M10 14h.01" strokeLinecap="round" />
              <circle cx="10" cy="10" r="7.5" />
            </svg>
          </div>
          <p className="text-sm text-slate-700">{error}</p>
          <button
            onClick={signOut}
            className="mt-5 w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            Sign in again
          </button>
        </div>
      </main>
    );
  }

  // A skeleton rather than the word "Loading" — the shell appears instantly
  // so the app feels like it started, not like it stalled.
  if (!me) {
    return (
      <div className="min-h-screen flex bg-[var(--background)]">
        <div className="m-4 mr-0 hidden w-64 shrink-0 rounded-3xl bg-white shadow-[var(--shadow-lift)] lg:block" />
        <div className="flex-1 p-8">
          <div className="skeleton h-4 w-24" />
          <div className="skeleton mt-3 h-8 w-64" />
          <div className="mt-8 grid gap-4 sm:grid-cols-3">
            <div className="skeleton h-24" />
            <div className="skeleton h-24" />
            <div className="skeleton h-24" />
          </div>
          <div className="skeleton mt-6 h-64" />
        </div>
      </div>
    );
  }

  const fullName = `${me.firstName} ${me.lastName}`.trim();
  // The page title for the header: the sidebar label of the current page, the dashboard name on the person's own home.
  const headerTitle = pageTitle(pathname.startsWith("/dashboard/recruit") ? [...CRM_HR_GROUPS, ...CRM_RECRUITER_GROUPS].flatMap((g) => g.items) : me.supervisor ? SUPERVISOR_ITEMS : GROUPS.flatMap((g) => g.items), pathname, me.role, pathname === homeFor(me.role, me.supervisor) ? (dashboardTitle(me.role, me.supervisor) ?? "Today") : null);
  const inCrm = pathname.startsWith("/dashboard/recruit") && recruit?.allowed === true;
  const recruitGroups = recruit?.isHr ? CRM_HR_GROUPS : CRM_RECRUITER_GROUPS;
  const groups = inCrm
    ? recruitGroups
    : me.supervisor
    ? SUPERVISOR_GROUPS
    : GROUPS.map((g) => ({
        ...g,
        items: g.items.filter(
          (i) =>
            (!i.roles || i.roles.includes(me.role)) &&
            !(i.notRoles && i.notRoles.includes(me.role)) &&
        (!i.crmOnly || crmAllowed)
        ),
      })).filter((g) => g.items.length > 0);

  const allHrefs = groups.flatMap((g) => g.items.map((i) => i.href));
  const renderSidebar = (compact: boolean) => (
    <aside aria-label="Main navigation" className={`flex h-full ${compact ? "w-[4.5rem]" : "w-64"} shrink-0 flex-col rounded-2xl bg-[var(--nav-bg)] shadow-[var(--shadow-card)] transition-[width] duration-200`}>
      {/* The ONE place the signed-in person is shown: their photo (or initials), full name, the My Profile link and the notification bell with its
          unread count. All of it comes from the authenticated user (/auth/me), for every role. */}
      <div className={`flex h-[4.5rem] shrink-0 items-center gap-3 ${compact ? "justify-center px-2" : "px-5"}`}>
        {compact ? (
          <Link href="/dashboard/profile" aria-label="My Profile" title={`${fullName} · My Profile`} className="shrink-0 rounded-full">
            <Avatar userId={me.id} name={fullName} photoAt={me.photoAt} size={40} />
          </Link>
        ) : (
          <>
            {/* a mouse shortcut next to the My Profile link: hidden from screen readers and the tab order so the same link is not announced twice */}
            <Link href="/dashboard/profile" aria-hidden="true" tabIndex={-1} className="shrink-0 rounded-full">
              <Avatar userId={me.id} name={fullName} photoAt={me.photoAt} size={40} />
            </Link>
            <div className="min-w-0">
              <p className="truncate text-[15px] font-bold leading-tight tracking-tight text-slate-900" title={fullName}>{fullName}</p>
              <Link
                href="/dashboard/profile"
                aria-current={pathname === "/dashboard/profile" ? "page" : undefined}
                className={`-my-1.5 block truncate py-1.5 text-[12px] font-medium hover:underline ${pathname === "/dashboard/profile" ? "text-[var(--nav-active)]" : "text-indigo-600"}`}
              >
                My Profile
              </Link>
            </div>
            <div className="ml-auto shrink-0 lg:hidden"><Bell /></div>
          </>
        )}
      </div>

      {recruit?.allowed && !compact && (
        <Link
          href={inCrm ? homeFor(me.role, me.supervisor) : "/dashboard/recruit"}
          onClick={() => setOpen(false)}
          data-testid="crm-switch-side"
          className="mx-3 mb-2 flex h-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] text-[12px] font-medium text-indigo-600 hover:bg-[var(--nav-hover)] lg:hidden"
        >
          {inCrm ? "Back to HRMS" : "Open Recruit CRM"}
        </Link>
      )}
      {inCrm && !compact && (
        <Link href={homeFor(me.role, me.supervisor)} className="mx-3 mb-1 hidden h-9 shrink-0 items-center rounded-lg px-3 text-[12px] font-medium text-slate-500 hover:bg-[var(--nav-hover)] hover:text-indigo-600 lg:flex">
          ← Back to HRMS
        </Link>
      )}
      <nav className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-4">
        {groups.map((group) => (
          <div key={group.title} className="mb-3">
            {compact ? (
              <div aria-hidden="true" className="mx-4 mb-2 mt-1 border-t border-[var(--border)]" />
            ) : (
              <p className="px-6 pb-1.5 pt-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">
                {group.title}
              </p>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                // Exactly one item is lit: a ?tab= shortcut when the address carries its tab, otherwise the plain page entry (see _shell/navActive.ts).
                const active = isNavActive(item.href, allHrefs, pathname, new URLSearchParams(navSearch));
                const Icon = item.icon;

                if (!item.ready) {
                  return (
                    <div
                      key={item.label}
                      title={compact ? `${item.label} (soon)` : undefined}
                      className={`mx-3 flex h-10 items-center rounded-lg text-[13px] text-slate-400 ${compact ? "justify-center" : "gap-3 px-3"}`}
                    >
                      <Icon className="h-[18px] w-[18px] shrink-0" />
                      {!compact && <span className="flex-1">{item.label}</span>}
                      {!compact && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-slate-500">
                          soon
                        </span>
                      )}
                    </div>
                  );
                }

                return (
                  <Link
                    key={item.label}
                    href={item.href}
                    onClick={(e) => {
                      // the Chat entry opens the drawer instead of a page
                      if (item.badge === "chat" && !(e.metaKey || e.ctrlKey || e.shiftKey)) { e.preventDefault(); openChat(); setOpen(false); return; }
                      // company, project and manager chosen on one filtered HR page follow you to the next one
                      if (e.metaKey || e.ctrlKey || e.shiftKey || !CARRY_PAGES.has(item.href.split("?")[0]) || !CARRY_PAGES.has(pathname)) return;
                      const here = new URLSearchParams(window.location.search);
                      const carry = new URLSearchParams();
                      for (const k of CARRIED) if (here.get(k)) carry.set(k, here.get(k) as string);
                      if (!carry.toString()) return;
                      e.preventDefault();
                      router.push(`${item.href}${item.href.includes("?") ? "&" : "?"}${carry.toString()}`);
                    }}
                    title={compact ? item.label : undefined}
                    aria-label={compact ? item.label : undefined}
                    className={`group relative mx-3 flex h-10 items-center rounded-lg text-[13px] ${compact ? "justify-center" : "gap-3 px-3"} ${
                      active
                        ? "bg-[var(--nav-active-bg)] font-semibold text-[var(--nav-active)]"
                        : "text-[var(--nav-text)] hover:bg-[var(--nav-hover)] hover:text-slate-900"
                    }`}
                  >
                    <Icon
                      className={`h-[18px] w-[18px] shrink-0 ${
                        active ? "text-[var(--nav-active)]" : "text-slate-400 group-hover:text-indigo-500"
                      }`}
                    />
                    {!compact && <span className="truncate">{item.label}</span>}
                    {item.badge === "chat" && chatUnread > 0 && (
                      <span data-testid="chat-badge" className={`rounded-full bg-rose-500 font-bold leading-none text-white ${compact ? "absolute right-1 top-0.5 px-1 py-0.5 text-[9px]" : "ml-auto px-1.5 py-0.5 text-[10px]"}`}>{Math.min(99, chatUnread)}</span>
                    )}
                    {item.badge === "queries" && pendingQueries > 0 && (
                      <span data-testid="queries-badge" className={`rounded-full bg-rose-500 font-bold leading-none text-white ${compact ? "absolute right-1 top-0.5 px-1 py-0.5 text-[9px]" : "ml-auto px-1.5 py-0.5 text-[10px]"}`}>{Math.min(99, pendingQueries)}</span>
                    )}
                    {/* The reference marks the current page with a bar on the
                        card's outer edge, readable from across a desk. */}
                    {active && (
                      <span className="absolute -left-3 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r bg-[var(--nav-active)]" />
                    )}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Pinned to the bottom: the theme switch and Logout only. */}
      <div className="shrink-0 border-t border-[var(--border)] p-3">
        {compact ? <div className="flex justify-center"><ThemeIconButton className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-[var(--nav-hover)] hover:text-indigo-600" /></div> : <ThemeRow />}
        <button
          onClick={signOut}
          title={compact ? "Logout" : undefined}
          aria-label="Logout"
          className={`mt-1 flex h-10 w-full items-center rounded-lg text-[13px] text-[var(--nav-text)] hover:bg-[var(--nav-hover)] hover:text-slate-900 ${compact ? "justify-center" : "gap-3 px-3"}`}
        >
          <svg viewBox="0 0 20 20" className="h-[18px] w-[18px] text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M8 16H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" strokeLinecap="round" />
            <path d="M12.5 7 15.5 10l-3 3M15.5 10H8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {!compact && "Logout"}
        </button>
      </div>
    </aside>
  );

  return (
    <MeContext.Provider value={me}>
      <ChatDrawerContext.Provider value={{ open: chatOpen, openChat, closeChat }}>
      <ThemeProvider>
      <NotificationsProvider>
      <Suspense fallback={null}><SearchBridge onChange={onNavSearch} /></Suspense>
      <div className="flex min-h-screen bg-[var(--background)]">
        {/* Desktop */}
        <div className="sticky top-0 hidden h-screen p-4 pr-0 lg:block">{renderSidebar(collapsed)}</div>

        {/* Mobile drawer — people will open this on a phone to clock in */}
        {open && (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
            <div
              className="absolute inset-0 bg-slate-900/50"
              onClick={() => setOpen(false)}
            />
            {/* Any link tapped inside the menu closes it, whether or not it leads to a different page. */}
            <div
              className="absolute left-0 top-0 h-full animate-in p-3"
              onClickCapture={(e) => { if ((e.target as HTMLElement).closest("a[href]")) setOpen(false); }}
            >
              {renderSidebar(false)}
            </div>
          </div>
        )}

        <div className="min-w-0 flex-1">
          {/* Mobile top bar */}
          <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--card)] lg:hidden">
            <div className="app-container flex h-14 items-center gap-3">
            <button
              onClick={() => setOpen(true)}
              aria-label="Open menu"
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
            >
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M3 6h14M3 10h14M3 14h14" strokeLinecap="round" />
              </svg>
            </button>
            <h1 className="min-w-0 truncate text-[16px] font-semibold tracking-tight text-slate-900">{headerTitle}</h1>
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <DemoRoleMenu role={me.supervisor ? "SUPERVISOR" : me.role} compact />
              <ThemeIconButton />
              <button type="button" onClick={() => openChat()} aria-label={chatUnread > 0 ? `Open chat, ${chatUnread} unread` : "Open chat"} aria-controls="chat-drawer" data-testid="chat-open-mobile" className="relative flex h-9 w-9 items-center justify-center rounded-full text-slate-500 hover:bg-[var(--nav-hover)]">
                <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 5.5A2 2 0 0 1 5.5 3.5h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3h0a2 2 0 0 1-2-2z" /></svg>
                {chatUnread > 0 && <span className="absolute -right-0.5 -top-0.5 min-w-[16px] rounded-full bg-rose-500 px-1 text-center text-[10px] font-bold leading-4 text-white">{Math.min(99, chatUnread)}</span>}
              </button>
              <Bell />
            </div>
            </div>
          </header>

          <TopBar me={me} title={headerTitle} onSignOut={signOut} collapsed={collapsed} onToggleSidebar={toggleSidebar} chatUnread={chatUnread} onOpenChat={() => openChat()} recruit={recruit?.allowed ? { inCrm, hrmsHome: homeFor(me.role, me.supervisor) } : undefined} />

          <main className="app-container app-main animate-in">{children}</main>
        </div>
      </div>
      <DemoBar role={me?.supervisor ? "SUPERVISOR" : me?.role} />
      <ChatDrawer open={chatOpen} activeId={chatActive} onSelect={setChatActive} onClose={closeChat} />
      </NotificationsProvider>
      </ThemeProvider>
      </ChatDrawerContext.Provider>
    </MeContext.Provider>
  );
}