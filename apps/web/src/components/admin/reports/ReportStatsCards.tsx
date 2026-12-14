"use client";

import { Flag, Clock, Search, CheckCircle, XCircle, CalendarDays } from "lucide-react";
import { AdminReportStats } from "@/lib/redux/api/adminApi";
import { useTranslations } from "next-intl";

interface Props {
  stats: AdminReportStats;
}

export default function ReportStatsCards({ stats }: Props) {
  const t = useTranslations("admin.reports");

  const CARDS = [
    {
      key: "total",
      label: t("stats_total"),
      icon: Flag,
      iconWrapper: "bg-brand-50 text-brand-600",
    },
    {
      key: "pending",
      label: t("stats_new"),
      icon: Clock,
      iconWrapper: "bg-amber-50 text-amber-500",
    },
    {
      key: "investigating",
      label: t("stats_investigating"),
      icon: Search,
      iconWrapper: "bg-blue-50 text-blue-600",
    },
    {
      key: "resolved",
      label: t("stats_resolved"),
      icon: CheckCircle,
      iconWrapper: "bg-emerald-50 text-emerald-600",
    },
    {
      key: "rejected",
      label: t("stats_rejected"),
      icon: XCircle,
      iconWrapper: "bg-red-50 text-red-500",
    },
    {
      key: "today",
      label: t("stats_today"),
      icon: CalendarDays,
      iconWrapper: "bg-purple-50 text-purple-600",
    },
  ] as const;

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
      {CARDS.map(({ key, label, icon: Icon, iconWrapper }) => {
        const value = stats[key as keyof AdminReportStats] as number;
        return (
          <div
            key={key}
            className="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm hover:shadow-md transition-shadow group"
          >
            <div className="flex items-center justify-between mb-3">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center ${iconWrapper}`}
              >
                <Icon className="w-4.5 h-4.5" />
              </div>
            </div>
            <p className="text-2xl font-black text-slate-900 tabular-nums">
              {value?.toLocaleString() ?? 0}
            </p>
            <p className="text-xs text-slate-500 font-medium mt-1">{label}</p>
          </div>
        );
      })}
    </div>
  );
}
