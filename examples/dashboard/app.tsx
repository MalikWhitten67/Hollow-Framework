import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  Progress,
  Select,
  Switch,
  ThemeProvider,
  darkTheme,
  lightTheme,
  useState,
  useTheme,
  type DataTableColumn,
} from "@vaderjs/hollow";

type RangeKey = "24h" | "7d" | "30d";

interface Endpoint {
  path: string;
  method: string;
  p95: number;
  share: number;
  slow: boolean;
}

interface RangeData {
  requests: number;
  latency: number;
  errorRate: number;
  uptime: string;
  requestsDelta: string;
  latencyDelta: string;
  errorDelta: string;
  latencyImproved: boolean;
  bars: number[];
  endpoints: Endpoint[];
}

const RANGE_DATA: Record<RangeKey, RangeData> = {
  "24h": {
    requests: 184300,
    latency: 142,
    errorRate: 0.42,
    uptime: "99.98%",
    requestsDelta: "+6.2% vs yesterday",
    latencyDelta: "-8 ms vs yesterday",
    errorDelta: "+0.05% vs yesterday",
    latencyImproved: true,
    bars: [38, 44, 52, 47, 61, 74, 82, 69, 58, 63, 71, 86, 91, 78, 66, 72, 80, 88, 95, 84, 76, 68, 59, 64],
    endpoints: [
      { path: "/api/orders", method: "GET", p95: 164, share: 82, slow: false },
      { path: "/api/checkout", method: "POST", p95: 320, share: 54, slow: true },
      { path: "/api/search", method: "GET", p95: 118, share: 46, slow: false },
      { path: "/api/session", method: "GET", p95: 64, share: 31, slow: false },
      { path: "/api/reports/export", method: "POST", p95: 410, share: 12, slow: true },
    ],
  },
  "7d": {
    requests: 1218000,
    latency: 138,
    errorRate: 0.38,
    uptime: "99.99%",
    requestsDelta: "+11.4% vs previous week",
    latencyDelta: "-4 ms vs previous week",
    errorDelta: "-0.02% vs previous week",
    latencyImproved: true,
    bars: [48, 55, 62, 58, 67, 74, 71, 79, 84, 77, 69, 73, 81, 88, 92, 86],
    endpoints: [
      { path: "/api/orders", method: "GET", p95: 158, share: 79, slow: false },
      { path: "/api/checkout", method: "POST", p95: 304, share: 58, slow: true },
      { path: "/api/search", method: "GET", p95: 109, share: 49, slow: false },
      { path: "/api/session", method: "GET", p95: 61, share: 34, slow: false },
      { path: "/api/reports/export", method: "POST", p95: 388, share: 14, slow: true },
    ],
  },
  "30d": {
    requests: 4892000,
    latency: 151,
    errorRate: 0.51,
    uptime: "99.97%",
    requestsDelta: "+18.9% vs previous month",
    latencyDelta: "+6 ms vs previous month",
    errorDelta: "+0.07% vs previous month",
    latencyImproved: false,
    bars: [42, 46, 51, 49, 55, 60, 57, 63, 68, 65, 62, 70, 75, 72, 78, 82, 80, 76, 84, 88],
    endpoints: [
      { path: "/api/orders", method: "GET", p95: 172, share: 84, slow: false },
      { path: "/api/checkout", method: "POST", p95: 342, share: 51, slow: true },
      { path: "/api/search", method: "GET", p95: 126, share: 44, slow: false },
      { path: "/api/session", method: "GET", p95: 68, share: 29, slow: false },
      { path: "/api/reports/export", method: "POST", p95: 436, share: 11, slow: true },
    ],
  },
};

const RANGE_OPTIONS = [
  { label: "Last 24 hours", value: "24h" },
  { label: "Last 7 days", value: "7d" },
  { label: "Last 30 days", value: "30d" },
];

export function DashboardApp() {
  const [dark, setDark] = useState(false);
  return (
    <ThemeProvider theme={dark ? darkTheme : lightTheme}>
      <Dashboard dark={dark} onDarkChange={setDark} />
    </ThemeProvider>
  );
}

function Dashboard({ dark, onDarkChange }: { dark: boolean; onDarkChange: (value: boolean) => void }) {
  const theme = useTheme();
  const colors = theme.colors;
  const [range, setRange] = useState<RangeKey>("24h");
  const [selected, setSelected] = useState<string | null>(null);
  const data = RANGE_DATA[range];

  const columns: DataTableColumn<Endpoint>[] = [
    {
      key: "path",
      header: "Endpoint",
      flex: 1,
      cell: (row) => (
        <row style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Badge variant="outline">{row.method}</Badge>
          <text style={{ fontSize: 13, color: colors.foreground }}>{row.path}</text>
        </row>
      ),
    },
    {
      key: "share",
      header: "Traffic",
      width: 190,
      cell: (row) => <Progress value={row.share} max={100} width={150} />,
    },
    {
      key: "p95",
      header: "p95",
      width: 86,
      align: "right",
      cell: (row) => row.p95 + " ms",
    },
    {
      key: "status",
      header: "Status",
      width: 96,
      cell: (row) => (
        <Badge variant={row.slow ? "destructive" : "secondary"}>{row.slow ? "Slow" : "Healthy"}</Badge>
      ),
    },
  ];

  const selectedEndpoint = data.endpoints.find((endpoint) => endpoint.path === selected) ?? null;
  const stats: Array<{ label: string; value: string; delta: string; variant: "secondary" | "destructive" }> = [
    { label: "Requests", value: (data.requests / 1000).toFixed(1) + "k", delta: data.requestsDelta, variant: "secondary" },
    { label: "p95 latency", value: data.latency + " ms", delta: data.latencyDelta, variant: data.latencyImproved ? "secondary" : "destructive" },
    { label: "Error rate", value: data.errorRate.toFixed(2) + "%", delta: data.errorDelta, variant: "destructive" },
    { label: "Uptime", value: data.uptime, delta: "rolling 30-day window", variant: "secondary" },
  ];

  return (
    <column
      style={{
        flexDirection: "column",
        height: 800,
        padding: 24,
        gap: 14,
        background: colors.background,
        color: colors.foreground,
        overflow: "hidden",
      }}
    >
      {/* Header */}
      <row style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", width: 932 }}>
        <column style={{ flexDirection: "column", gap: 2 }}>
          <text style={{ fontSize: 22, fontWeight: 700, color: colors.foreground }}>Pulse</text>
          <text style={{ fontSize: 12, color: colors.mutedForeground }}>
            Service health at a glance - sample data, no network calls
          </text>
        </column>
        <row style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
          <Select
            value={range}
            options={RANGE_OPTIONS}
            onChange={(value) => setRange(value as RangeKey)}
            width={150}
            aria-label="Time range"
          />
          <Switch checked={dark} onChange={onDarkChange}>
            Dark
          </Switch>
        </row>
      </row>

      {/* Stat cards */}
      <row style={{ flexDirection: "row", gap: 12, width: 932 }}>
        {stats.map((stat) => (
          <Card key={stat.label} style={{ flex: 1 }}>
            <CardHeader>
              <CardDescription>{stat.label}</CardDescription>
              <CardTitle>{stat.value}</CardTitle>
            </CardHeader>
            <CardContent>
              <Badge variant={stat.variant}>{stat.delta}</Badge>
            </CardContent>
          </Card>
        ))}
      </row>

      {/* Bar chart */}
      <Card>
        <CardHeader>
          <CardTitle>Request volume</CardTitle>
          <CardDescription>{"Relative traffic per bucket for " + RANGE_OPTIONS.find((option) => option.value === range)?.label.toLowerCase()}</CardDescription>
        </CardHeader>
        <CardContent>
          <row style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, height: 136, width: 860 }}>
            {data.bars.map((value, index) => (
              <column
                key={index}
                style={{
                  width: 26,
                  height: Math.max(8, Math.round((value / 100) * 132)),
                  background: colors.primary,
                  borderRadius: 5,
                }}
              />
            ))}
          </row>
          <row style={{ flexDirection: "row", justifyContent: "space-between", width: 860, paddingTop: 6 }}>
            <text style={{ fontSize: 11, color: colors.mutedForeground }}>Start of range</text>
            <text style={{ fontSize: 11, color: colors.mutedForeground }}>Now</text>
          </row>
        </CardContent>
      </Card>

      {/* Endpoint table */}
      <Card>
        <CardHeader>
          <CardTitle>Top endpoints</CardTitle>
          <CardDescription>Click a row to inspect it</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable
            columns={columns}
            rows={data.endpoints}
            rowKey={(row) => row.path}
            selectionMode="single"
            selectedKeys={selected ? [selected] : []}
            onSelectionChange={(keys) => setSelected(keys.length > 0 ? String(keys[keys.length - 1]) : null)}
            caption="Endpoint traffic and latency"
          />
          <text style={{ fontSize: 12, color: colors.mutedForeground, paddingTop: 6 }}>
            {selectedEndpoint
              ? selectedEndpoint.method + " " + selectedEndpoint.path + " - p95 " + selectedEndpoint.p95 + " ms, " + selectedEndpoint.share + "% of traffic"
              : "No endpoint selected"}
          </text>
        </CardContent>
      </Card>
    </column>
  );
}
