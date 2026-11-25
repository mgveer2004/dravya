import {
  CursorPaginationQuerySchema,
  ENTITY_STATUSES,
  FACILITY_TYPES,
  ROLES,
  VISIT_STATUSES,
} from "@dravya/shared";

const defaultPage = CursorPaginationQuerySchema.parse({});

const sharedContracts = [
  { label: "Roles", values: ROLES },
  { label: "Visit statuses", values: VISIT_STATUSES },
  { label: "Entity statuses", values: ENTITY_STATUSES },
  { label: "Facility types", values: FACILITY_TYPES },
] as const;

export default function HomePage() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-16">
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">Dravya Manager Dashboard</h1>
        <p className="text-slate-600">
          Workspace skeleton is running. <code>@dravya/shared</code> resolved and its Zod
          pagination contract defaults to <code>limit={defaultPage.limit}</code>.
        </p>
      </header>

      <section className="grid gap-4 sm:grid-cols-2">
        {sharedContracts.map(({ label, values }) => (
          <div key={label} className="rounded-lg border border-slate-200 bg-white p-4">
            <h2 className="mb-2 text-sm font-medium text-slate-500">{label}</h2>
            <ul className="flex flex-wrap gap-1.5">
              {values.map((value) => (
                <li
                  key={value}
                  className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700"
                >
                  {value}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </main>
  );
}
