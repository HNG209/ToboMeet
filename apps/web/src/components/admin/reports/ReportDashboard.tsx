import { AdminReportStats } from "@/lib/redux/api/adminApi";
import ReportStatsCards from "./ReportStatsCards";
import ReportBarChart from "./ReportBarChart";
import ReportRecentActivities from "./ReportRecentActivities";
import ReportStatusPieChart from "./ReportStatusPieChart";
import { ReportStatsSkeleton, ReportChartSkeleton } from "./ReportSkeletonRow";

interface ReportDashboardProps {
  stats?: AdminReportStats;
  range: string;
  setRange: (r: string) => void;
  isLoading: boolean;
  isFetching: boolean;
}

export default function ReportDashboard({
  stats,
  range,
  setRange,
  isLoading,
  isFetching,
}: ReportDashboardProps) {
  return (
    <div className="space-y-6">
      {/* Stats Cards */}
      {isLoading ? (
        <ReportStatsSkeleton />
      ) : stats ? (
        <div className={isFetching ? "opacity-60 transition-opacity duration-200" : "transition-opacity duration-200"}>
          <ReportStatsCards stats={stats} />
        </div>
      ) : null}

      {/* Bar Chart */}
      {isLoading ? (
        <ReportChartSkeleton />
      ) : stats?.chartData ? (
        <div className={isFetching ? "opacity-60 transition-opacity duration-200" : "transition-opacity duration-200"}>
          <ReportBarChart
            data={stats.chartData}
            range={range}
            setRange={setRange}
            isFetching={isFetching}
          />
        </div>
      ) : null}

      {/* Bottom widgets grid (Recent activities and Report Type Pie Chart) */}
      {isLoading ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <ReportChartSkeleton />
          <ReportChartSkeleton />
        </div>
      ) : stats ? (
        <div className={`grid grid-cols-1 lg:grid-cols-2 gap-6 ${isFetching ? "opacity-60 transition-opacity duration-200" : "transition-opacity duration-200"}`}>
          <ReportRecentActivities activities={stats.recentActivities} isLoading={isFetching} />
          <ReportStatusPieChart byStatus={stats.byStatus} byType={stats.byType} />
        </div>
      ) : null}
    </div>
  );
}
