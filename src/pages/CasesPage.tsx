import { useState, useRef, useEffect } from "react";
import { useMinLoader } from "@/hooks/useMinLoader";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Plus, Search, Pencil, Download, BriefcaseBusiness, Filter, Trash2, CheckSquare, Eye, RefreshCw, UserPlus, Users } from "lucide-react";
import { CaseFileImport } from "@/components/CaseFileImport";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { usePagination } from "@/hooks/usePagination";
import { TablePagination } from "@/components/TablePagination";
import { DeleteConfirm } from "@/components/DeleteConfirm";
import { exportToCSV } from "@/lib/export";
import { PageLoader } from "@/components/PageLoader";
import { writeAuditLog } from "@/lib/auditLog";
import { logCaughtError } from "@/lib/errorLog";
import { CASE_STATUSES, CASE_STATUS_FILTER, CASE_STATUS_CONFIG, type CaseStatus } from "@/lib/constants";
import { restGet, restGetAll, restInsert, restUpdate, restDelete } from "@/lib/restClient";
import { triggerSms } from "@/lib/smsService";
import { triggerEmail, caseCreatedEmail, caseUpdatedEmail, advocateAssignedEmail } from "@/lib/emailService";
import { isValidCnr, syncCaseWithECourts, fetchCaseSnapshotForImport, snapshotToCaseFields, saveInitialSnapshot, type ECourtsSnapshot } from "@/lib/ecourts";

type CaseRow = {
  id: string;
  case_number: string;
  title: string;
  description: string | null;
  status: string;
  court_name: string | null;
  court_type: string | null;
  client_id: string | null;
  advocate_id: string | null;
  cnr_number: string | null;
  file_number: string | null;
  case_stage: string | null;
  stage: string | null;
  next_hearing_date: string | null;
  last_hearing_date: string | null;
  case_imported_date: string | null;
  case_tags: string | null;
  case_side: string | null;
  disposed_date: string | null;
  document_size: string | null;
  fir_number: string | null;
  police_station: string | null;
  case_notes_1: string | null;
  case_notes_2: string | null;
  filing_date: string | null;
  created_at: string;
};

const emptyForm = {
  case_number: "", title: "", description: "", status: "open",
  court_name: "", court_type: "", client_id: "", advocate_id: "",
  filing_date: "", template_id: "", matter_id: "",
  cnr_number: "", file_number: "", case_stage: "", stage: "",
  last_hearing_date: "", next_hearing_date: "", case_imported_date: "",
  case_tags: "", case_side: "", disposed_date: "", document_size: "",
  fir_number: "", police_station: "", case_notes_1: "", case_notes_2: "",
};

export default function CasesPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortBy, setSortBy] = useState<"created_at" | "next_hearing_date" | "case_number" | "title">("created_at");
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const prevAdvocateRef = useRef<string>(""); // advocate_id before an edit, to detect assignment changes
  const [cnrLookup, setCnrLookup] = useState(""); // CNR entered in the "Add from eCourts" box
  const importedSnapshotRef = useRef<ECourtsSnapshot | null>(null); // snapshot fetched by CNR, stored after case creation
  const [form, setForm] = useState(emptyForm);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchParams, setSearchParams] = useSearchParams();
  // Inline "new client" inside the case form, so you never have to leave the form
  // just to create a client. Mobile is required here because SMS rides on it.
  const [clientMode, setClientMode] = useState<"existing" | "new">("existing");
  const [newClient, setNewClient] = useState({ name: "", phone: "", email: "" });
  // Case source: create a brand-new case (CNR/manual) OR link one already in the app.
  const [caseMode, setCaseMode] = useState<"new" | "existing">("new");
  const [linkCaseId, setLinkCaseId] = useState("");

  // Opened from a Client page ("New case for this client") → prefill + open dialog.
  useEffect(() => {
    const clientParam = searchParams.get("client");
    if (!clientParam) return;
    setEditId(null);
    prevAdvocateRef.current = "";
    setForm({ ...emptyForm, client_id: clientParam });
    setClientMode("existing");
    setNewClient({ name: "", phone: "", email: "" });
    setOpen(true);
    searchParams.delete("client");
    setSearchParams(searchParams, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const CASE_COLUMNS = "id,case_number,title,status,court_name,court_type,case_stage,stage,case_side,cnr_number,file_number,filing_date,next_hearing_date,last_hearing_date,case_imported_date,case_tags,disposed_date,document_size,fir_number,police_station,case_notes_1,case_notes_2,description,client_id,advocate_id,created_at";

  const { data: cases = [], isLoading } = useQuery({
    queryKey: ["cases"],
    queryFn: () => restGetAll<CaseRow>(`cases?select=${CASE_COLUMNS}&order=created_at.desc`),
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["clients"],
    queryFn: async () => {
      const { data } = await supabase.from("clients").select("id, name");
      return data || [];
    },
  });
  const { data: advocates = [] } = useQuery({
    queryKey: ["advocates"],
    queryFn: async () => {
      const { data } = await supabase.from("advocates").select("id, name");
      return data || [];
    },
  });

  // ── Save (create / update) ──────────────────────────────────────────────
  const saveMutation = useMutation({
    mutationFn: async () => {
      // ── Link an existing case to a client (no new case created) ──────────
      if (!editId && caseMode === "existing") {
        if (!linkCaseId) throw new Error("Pehle ek existing case select karo.");
        let clientForLink = form.client_id;
        if (clientMode === "new" && newClient.name.trim()) {
          const digits = newClient.phone.replace(/\D/g, "").slice(-10);
          if (!/^\d{10}$/.test(digits)) throw new Error("New client ke liye valid 10-digit mobile number daalo — SMS isi par jaata hai.");
          const createdClient = await restInsert<{ id: string }>("clients", {
            name: newClient.name.trim(), phone: digits, email: newClient.email.trim() || null, created_by: user!.id,
          }, { returning: true });
          clientForLink = createdClient[0]?.id || "";
          queryClient.invalidateQueries({ queryKey: ["clients"] });
        }
        if (!clientForLink) throw new Error("Case ko link karne ke liye ek client chuno ya naya banao.");
        const linkPayload: Record<string, any> = { client_id: clientForLink };
        if (form.advocate_id) linkPayload.advocate_id = form.advocate_id;
        await restUpdate("cases", `id=eq.${linkCaseId}`, linkPayload);
        await writeAuditLog({ user_id: user!.id, action: "update", table_name: "cases", record_id: linkCaseId, new_data: linkPayload });
        return { isCreate: false as const, caseId: linkCaseId };
      }

      const { client_id, advocate_id, filing_date, template_id, matter_id,
        last_hearing_date, next_hearing_date, case_imported_date, disposed_date,
        ...rest } = form;
      // Inline new client: create it first, then link the case to it.
      let effectiveClientId = client_id;
      if (!editId && clientMode === "new" && newClient.name.trim()) {
        const digits = newClient.phone.replace(/\D/g, "").slice(-10);
        if (!/^\d{10}$/.test(digits)) throw new Error("New client ke liye valid 10-digit mobile number daalo — SMS isi par jaata hai.");
        const createdClient = await restInsert<{ id: string }>("clients", {
          name: newClient.name.trim(),
          phone: digits,
          email: newClient.email.trim() || null,
          created_by: user!.id,
        }, { returning: true });
        effectiveClientId = createdClient[0]?.id || "";
        queryClient.invalidateQueries({ queryKey: ["clients"] });
      }
      const payload: Record<string, any> = {
        ...rest,
        client_id: effectiveClientId || null,
        advocate_id: advocate_id || null, 
        filing_date: filing_date || null,
        last_hearing_date: last_hearing_date || null,
        next_hearing_date: next_hearing_date || null,
        case_imported_date: case_imported_date || null,
        disposed_date: disposed_date || null,
      };
      // Remove empty string fields to avoid DB issues
      Object.keys(payload).forEach(k => {
        if (payload[k] === "") payload[k] = null;
      });
      // Remove template_id and matter_id from payload (not in DB)
      delete payload.template_id;
      delete payload.matter_id;

      if (editId) {
        await restUpdate("cases", `id=eq.${editId}`, payload);
        await writeAuditLog({ user_id: user!.id, action: "update", table_name: "cases", record_id: editId, new_data: payload });
        return { isCreate: false as const, caseId: editId };
      }
      const created = await restInsert<{ id: string }>("cases", { ...payload, created_by: user!.id }, { returning: true });
      const newId = created[0]?.id;
      await writeAuditLog({ user_id: user!.id, action: "insert", table_name: "cases", record_id: newId, new_data: payload });
      // If this case was fetched from eCourts by CNR, store its court history now
      // so the eCourts tab shows it immediately (no second slow/paid refresh).
      if (newId && importedSnapshotRef.current) {
        await saveInitialSnapshot(newId, importedSnapshotRef.current, user!.id).catch(() => undefined);
      }
      return { isCreate: true as const, caseId: newId };
    },
    onSuccess: () => {
      const wasLink = !editId && caseMode === "existing";
      queryClient.invalidateQueries({ queryKey: ["cases"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard-cases"] });
      importedSnapshotRef.current = null;
      // Automatic "advocate assigned" SMS to the client — only when the advocate
      // actually changed, so unrelated case edits don't re-send (opt-in per template).
      const newAdvocate = form.advocate_id || "";
      if (newAdvocate && newAdvocate !== prevAdvocateRef.current && form.client_id) {
        const advocateName = advocates.find((a) => a.id === newAdvocate)?.name;
        const clientId = form.client_id;
        if (advocateName) {
          void (async () => {
            try {
              const rows = await restGet<{ phone: string | null }>(`clients?select=phone&id=eq.${clientId}&limit=1`);
              const phone = rows[0]?.phone;
              if (phone) await triggerSms("advocate_assigned", "advocate_assigned", phone, [advocateName]);
            } catch { /* never block case save */ }
          })();
        }
      }
      // Internal email updates (Brevo) — fire-and-forget, never block the save.
      if (!editId && !wasLink) {
        const ec = caseCreatedEmail(form.case_number, form.title, user?.email ?? undefined);
        void triggerEmail("case_created", ec.subject, ec.body, { clientId: form.client_id || null });
      }
      // Any edit to an existing case → internal "case updated" email.
      if (editId) {
        const eu = caseUpdatedEmail(form.case_number, form.title, user?.email ?? undefined);
        void triggerEmail("case_updated", eu.subject, eu.body, { caseId: editId, clientId: form.client_id || null });
      }
      if (newAdvocate && newAdvocate !== prevAdvocateRef.current) {
        const advName = advocates.find((a) => a.id === newAdvocate)?.name;
        if (advName) {
          const ea = advocateAssignedEmail(form.case_number, advName);
          void triggerEmail("advocate_assigned", ea.subject, ea.body);
        }
      }
      closeDialog();
      toast.success(editId ? "Case updated successfully" : wasLink ? "Case client se link ho gaya" : "Case created successfully");
    },
    onError: (e: Error) => {
      logCaughtError(e, "CasesPage.saveMutation", user?.id);
      toast.error(e.message);
    },
  });

  // ── Fetch case details from eCourts by CNR and pre-fill the form ─────────
  const ecourtsLookupMutation = useMutation({
    mutationFn: async () => fetchCaseSnapshotForImport(cnrLookup),
    onSuccess: (snapshot) => {
      importedSnapshotRef.current = snapshot; // stored into the case's history after Create
      setForm(prev => ({ ...prev, ...snapshotToCaseFields(snapshot) }));
      toast.success("Case details fetched from eCourts. Review and click Create Case.");
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not fetch this CNR from eCourts"),
  });

  // ── Delete single (optimistic) ──────────────────────────────────────────
  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await restDelete("cases", `id=eq.${id}`);
      await writeAuditLog({ user_id: user!.id, action: "delete", table_name: "cases", record_id: id });
    },
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ["cases"] });
      const prev = queryClient.getQueryData<CaseRow[]>(["cases"]);
      queryClient.setQueryData<CaseRow[]>(["cases"], old => (old || []).filter(c => c.id !== id));
      return { prev };
    },
    onError: (e: Error, _, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(["cases"], ctx.prev);
      logCaughtError(e, "CasesPage.deleteMutation", user?.id);
      toast.error(e.message);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["cases"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard-cases"] });
    },
    onSuccess: () => toast.success("Case deleted"),
  });

  // ── Bulk delete (optimistic) ────────────────────────────────────────────
  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const idsParam = ids.map(i => `"${i}"`).join(",");
      await restDelete("cases", `id=in.(${idsParam})`);
      await Promise.all(ids.map(id => writeAuditLog({ user_id: user!.id, action: "delete", table_name: "cases", record_id: id })));
    },
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: ["cases"] });
      const prev = queryClient.getQueryData<CaseRow[]>(["cases"]);
      const idSet = new Set(ids);
      queryClient.setQueryData<CaseRow[]>(["cases"], old => (old || []).filter(c => !idSet.has(c.id)));
      setSelectedIds(new Set());
      return { prev };
    },
    onError: (e: Error, _, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(["cases"], ctx.prev);
      logCaughtError(e, "CasesPage.bulkDeleteMutation", user?.id);
      toast.error(e.message);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["cases"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard-cases"] });
    },
    onSuccess: (_, ids) => toast.success(`${ids.length} case(s) deleted`),
  });

  const ecourtsRefreshMutation = useMutation({
    mutationFn: async (rows: CaseRow[]) => {
      if (!user?.id) throw new Error("Please sign in again");
      const validRows = rows.filter(row => isValidCnr(row.cnr_number));
      if (!validRows.length) throw new Error("Selected cases do not have a valid CNR number");

      const results: Array<{ row: CaseRow; error?: string }> = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < validRows.length) {
          const row = validRows[cursor++];
          try {
            await syncCaseWithECourts(row, user.id);
            results.push({ row });
          } catch (error: unknown) {
            results.push({ row, error: error instanceof Error ? error.message : "Refresh failed" });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(2, validRows.length) }, worker));
      return {
        successCount: results.filter(result => !result.error).length,
        failed: results.filter(result => result.error),
        skippedCount: rows.length - validRows.length,
      };
    },
    onSuccess: ({ successCount, failed, skippedCount }) => {
      queryClient.invalidateQueries({ queryKey: ["cases"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard-cases"] });
      setSelectedIds(new Set());
      if (successCount) toast.success(`${successCount} case${successCount === 1 ? "" : "s"} refreshed from eCourts`);
      if (failed.length || skippedCount) {
        toast.warning(`${failed.length} failed, ${skippedCount} skipped without valid CNR`);
      }
    },
    onError: (error: unknown) => toast.error(error instanceof Error ? error.message : "eCourts refresh failed"),
  });

  const resetNewClient = () => { setClientMode("existing"); setNewClient({ name: "", phone: "", email: "" }); setCaseMode("new"); setLinkCaseId(""); };
  const closeDialog = () => { setOpen(false); setEditId(null); setForm(emptyForm); setCnrLookup(""); importedSnapshotRef.current = null; resetNewClient(); };
  const openEdit = (c: CaseRow) => {
    setEditId(c.id);
    resetNewClient();
    prevAdvocateRef.current = c.advocate_id || "";
    setForm({
      case_number: c.case_number,
      title: c.title,
      description: c.description || "",
      status: c.status,
      court_name: c.court_name || "",
      court_type: c.court_type || "",
      client_id: c.client_id || "",
      advocate_id: c.advocate_id || "",
      filing_date: c.filing_date || "",
      matter_id: "",
      template_id: "",
      cnr_number: c.cnr_number || "",
      file_number: c.file_number || "",
      case_stage: c.case_stage || "",
      stage: c.stage || "",
      last_hearing_date: c.last_hearing_date || "",
      next_hearing_date: c.next_hearing_date || "",
      case_imported_date: c.case_imported_date || "",
      case_tags: c.case_tags || "",
      case_side: c.case_side || "",
      disposed_date: c.disposed_date || "",
      document_size: c.document_size || "",
      fir_number: c.fir_number || "",
      police_station: c.police_station || "",
      case_notes_1: c.case_notes_1 || "",
      case_notes_2: c.case_notes_2 || "",
    });
    setOpen(true);
  };

  const filtered = cases
    .filter(c =>
      (c.title || "").toLowerCase().includes(search.toLowerCase()) ||
      (c.case_number || "").toLowerCase().includes(search.toLowerCase()),
    )
    .filter(c => {
      if (statusFilter === "all") return true;
      if (statusFilter === "court") return (c.court_type || "").toLowerCase().includes("court") || (c.court_name || "").length > 0;
      if (statusFilter === "affidavit") return (c.case_stage || "").toLowerCase().includes("affidavit") || (c.title || "").toLowerCase().includes("affidavit");
      return c.status === statusFilter;
    })
    .sort((a, b) => {
      const av = (a as any)[sortBy] || "";
      const bv = (b as any)[sortBy] || "";
      if (sortBy === "next_hearing_date" || sortBy === "created_at") {
        return (bv || "").localeCompare(av || ""); // newest first
      }
      return (av || "").localeCompare(bv || "");
    });

  const { paginatedItems, currentPage, totalPages, totalItems, startIndex, nextPage, prevPage, goToPage } = usePagination(filtered);

  // ── Selection helpers ───────────────────────────────────────────────────
  const allPageSelected = paginatedItems.length > 0 && paginatedItems.every(c => selectedIds.has(c.id));

  const toggleAll = () => {
    if (allPageSelected) {
      setSelectedIds(prev => {
        const next = new Set(prev);
        paginatedItems.forEach(c => next.delete(c.id));
        return next;
      });
    } else {
      setSelectedIds(prev => {
        const next = new Set(prev);
        paginatedItems.forEach(c => next.add(c.id));
        return next;
      });
    }
  };

  const toggleRow = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) { next.delete(id); } else { next.add(id); }
      return next;
    });
  };

  const handleBulkExport = () => {
    const selected = filtered.filter(c => selectedIds.has(c.id));
    exportToCSV(
      selected.map(c => ({
        case_number: c.case_number,
        title: c.title,
        court: c.court_name || "",
        court_type: c.court_type || "",
        status: c.status,
        case_stage: c.case_stage || "",
        next_hearing_date: c.next_hearing_date || "",
      })),
      "cases-export",
    );
  };

  const showLoader = useMinLoader(isLoading);
  if (showLoader) return <PageLoader />;

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <PageHeader title="Case Management" breadcrumbs={[{ label: "Dashboard", path: "/" }, { label: "Cases" }]} />
        <div className="flex gap-2 w-full sm:w-auto">
          <CaseFileImport />
          <Button
            variant="outline"
            onClick={() =>
              exportToCSV(
                filtered.map(c => ({
                  case_number: c.case_number,
                  title: c.title,
                  court: c.court_name || "",
                  court_type: c.court_type || "",
                  status: c.status,
                  case_stage: c.case_stage || "",
                  next_hearing_date: c.next_hearing_date || "",
                })),
                "cases",
              )
            }
            className="bg-background"
          >
            <Download className="w-4 h-4 mr-2" /> Export
          </Button>

          <Dialog open={open} onOpenChange={v => { if (!v) closeDialog(); else setOpen(true); }}>
            <DialogTrigger asChild>
              <Button onClick={() => { setEditId(null); prevAdvocateRef.current = ""; setForm(emptyForm); setCnrLookup(""); importedSnapshotRef.current = null; resetNewClient(); }} className="bg-primary text-primary-foreground shadow-sm hover:shadow-md transition-all">
                <Plus className="w-4 h-4 mr-2" /> New Case
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-2xl">
              <DialogHeader><DialogTitle className="text-xl font-bold">{editId ? "Edit Case Detail" : "Create New Case"}</DialogTitle></DialogHeader>
              <div className="grid gap-4 py-4 max-h-[70vh] overflow-y-auto px-1 custom-scrollbar">
                {!editId && (
                  <div className="flex rounded-lg border border-border bg-muted/30 p-1">
                    <button type="button" onClick={() => setCaseMode("new")}
                      className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${caseMode === "new" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>
                      Add new case
                    </button>
                    <button type="button" onClick={() => setCaseMode("existing")}
                      className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${caseMode === "existing" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>
                      Select existing case
                    </button>
                  </div>
                )}
                {!editId && caseMode === "new" && (
                  <div className="rounded-lg border border-amber-400/40 bg-amber-50/60 dark:bg-amber-950/20 p-3 space-y-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Download className="w-4 h-4 text-amber-600" /> Add from eCourts (by CNR)
                    </div>
                    <p className="text-xs text-muted-foreground">Paste the 16-character CNR number — court name, status, hearing dates and parties fill in automatically.</p>
                    <div className="flex gap-2">
                      <Input value={cnrLookup} onChange={e => setCnrLookup(e.target.value.toUpperCase())} placeholder="e.g. MHAK010123456782024" className="bg-background font-mono" maxLength={16} />
                      <Button type="button" variant="outline" onClick={() => ecourtsLookupMutation.mutate()} disabled={!isValidCnr(cnrLookup) || ecourtsLookupMutation.isPending} className="shrink-0 gap-1.5">
                        <RefreshCw className={`w-4 h-4 ${ecourtsLookupMutation.isPending ? "animate-spin" : ""}`} />
                        {ecourtsLookupMutation.isPending ? "Fetching..." : "Fetch"}
                      </Button>
                    </div>
                    {ecourtsLookupMutation.isPending && <p className="text-[11px] text-amber-600">Contacting eCourts… a brand-new CNR can take a minute or two.</p>}
                  </div>
                )}
                {!editId && caseMode === "existing" && (
                  <div className="grid gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
                    <Label className="font-semibold text-muted-foreground">Select an existing case</Label>
                    <Select value={linkCaseId} onValueChange={setLinkCaseId}>
                      <SelectTrigger className="bg-background"><SelectValue placeholder="Choose a case already in the app" /></SelectTrigger>
                      <SelectContent className="max-h-72">
                        {cases.map(c => <SelectItem key={c.id} value={c.id}>{c.case_number} — {c.title}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <p className="text-[11px] text-muted-foreground">Yeh case niche chune/banaye gaye client se link ho jaayega. Naya case banana ho to upar "Add new case" chuno.</p>
                  </div>
                )}
                {(editId || caseMode === "new") && (<>
                <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Case Number *</Label><Input value={form.case_number} onChange={e => setForm(p => ({ ...p, case_number: e.target.value }))} className="bg-muted/50" /></div>
                <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Title *</Label><Input value={form.title} onChange={e => setForm(p => ({ ...p, title: e.target.value }))} className="bg-muted/50" /></div>
                <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Description</Label><Input value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} className="bg-muted/50" /></div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Court Name</Label><Input value={form.court_name} onChange={e => setForm(p => ({ ...p, court_name: e.target.value }))} className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Court Type</Label><Input value={form.court_type} onChange={e => setForm(p => ({ ...p, court_type: e.target.value }))} placeholder="e.g. JMFC / ACJM / Civil" className="bg-muted/50" /></div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Filing Date</Label><Input type="date" value={form.filing_date} onChange={e => setForm(p => ({ ...p, filing_date: e.target.value }))} className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">File Number</Label><Input value={form.file_number} onChange={e => setForm(p => ({ ...p, file_number: e.target.value }))} placeholder="e.g. 123/2024" className="bg-muted/50" /></div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">CNR Number</Label><Input value={form.cnr_number} onChange={e => setForm(p => ({ ...p, cnr_number: e.target.value }))} placeholder="e.g. MHAK010012345" className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Case Side</Label><Input value={form.case_side} onChange={e => setForm(p => ({ ...p, case_side: e.target.value }))} placeholder="e.g. Complainant / Respondent" className="bg-muted/50" /></div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Case Stage</Label><Input value={form.case_stage} onChange={e => setForm(p => ({ ...p, case_stage: e.target.value }))} placeholder="e.g. Evidence / Arguments" className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Stage</Label><Input value={form.stage} onChange={e => setForm(p => ({ ...p, stage: e.target.value }))} placeholder="e.g. Pending / Final" className="bg-muted/50" /></div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Next Hearing Date</Label><Input type="date" value={form.next_hearing_date} onChange={e => setForm(p => ({ ...p, next_hearing_date: e.target.value }))} className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Last Hearing Date</Label><Input type="date" value={form.last_hearing_date} onChange={e => setForm(p => ({ ...p, last_hearing_date: e.target.value }))} className="bg-muted/50" /></div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">FIR Number</Label><Input value={form.fir_number} onChange={e => setForm(p => ({ ...p, fir_number: e.target.value }))} placeholder="e.g. FIR 456/2024" className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Police Station</Label><Input value={form.police_station} onChange={e => setForm(p => ({ ...p, police_station: e.target.value }))} placeholder="e.g. Ramdaspeth, Akola" className="bg-muted/50" /></div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Disposed Date</Label><Input type="date" value={form.disposed_date} onChange={e => setForm(p => ({ ...p, disposed_date: e.target.value }))} className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Case Tags</Label><Input value={form.case_tags} onChange={e => setForm(p => ({ ...p, case_tags: e.target.value }))} placeholder="e.g. NI Act, 138, Cheque" className="bg-muted/50" /></div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Document Size</Label><Input value={form.document_size} onChange={e => setForm(p => ({ ...p, document_size: e.target.value }))} placeholder="e.g. 25 pages" className="bg-muted/50" /></div>
                  <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Case Imported Date</Label><Input type="date" value={form.case_imported_date} onChange={e => setForm(p => ({ ...p, case_imported_date: e.target.value }))} className="bg-muted/50" /></div>
                </div>
                <div className="grid gap-2">
                  <Label className="font-semibold text-muted-foreground">Status</Label>
                  <Select value={form.status} onValueChange={v => setForm(p => ({ ...p, status: v }))}>
                    <SelectTrigger className="bg-muted/50"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CASE_STATUSES.map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Case Notes 1</Label><Input value={form.case_notes_1} onChange={e => setForm(p => ({ ...p, case_notes_1: e.target.value }))} placeholder="Additional notes..." className="bg-muted/50" /></div>
                <div className="grid gap-2"><Label className="font-semibold text-muted-foreground">Case Notes 2</Label><Input value={form.case_notes_2} onChange={e => setForm(p => ({ ...p, case_notes_2: e.target.value }))} placeholder="Additional notes..." className="bg-muted/50" /></div>
                </>)}
                <div className="grid gap-2">
                  <div className="flex items-center justify-between">
                    <Label className="font-semibold text-muted-foreground">Client</Label>
                    {!editId && (
                      <button type="button" onClick={() => setClientMode(m => (m === "new" ? "existing" : "new"))}
                        className="flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                        {clientMode === "new"
                          ? <><Users className="w-3 h-3" />Choose existing</>
                          : <><UserPlus className="w-3 h-3" />New client</>}
                      </button>
                    )}
                  </div>
                  {clientMode === "new" && !editId ? (
                    <div className="grid gap-2 rounded-lg border border-dashed border-primary/40 bg-primary/5 p-3">
                      <Input value={newClient.name} onChange={e => setNewClient(p => ({ ...p, name: e.target.value }))} placeholder="Client full name *" className="bg-background" />
                      <div className="grid grid-cols-2 gap-2">
                        <Input value={newClient.phone} onChange={e => setNewClient(p => ({ ...p, phone: e.target.value }))} placeholder="Mobile 10-digit *" inputMode="numeric" className="bg-background" />
                        <Input value={newClient.email} onChange={e => setNewClient(p => ({ ...p, email: e.target.value }))} placeholder="Email (optional)" className="bg-background" />
                      </div>
                      <p className="text-[11px] text-muted-foreground">Yeh client turant ban kar case se link ho jaayega. Mobile zaroori hai — automatic SMS isi number par jaata hai.</p>
                    </div>
                  ) : (
                    <Select value={form.client_id} onValueChange={v => setForm(p => ({ ...p, client_id: v }))}>
                      <SelectTrigger className="bg-muted/50"><SelectValue placeholder="Select client" /></SelectTrigger>
                      <SelectContent>{clients.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                </div>
                <div className="grid gap-2">
                  <Label className="font-semibold text-muted-foreground">Advocate</Label>
                  <Select value={form.advocate_id} onValueChange={v => setForm(p => ({ ...p, advocate_id: v }))}>
                    <SelectTrigger className="bg-muted/50"><SelectValue placeholder="Select advocate" /></SelectTrigger>
                    <SelectContent>{advocates.map(a => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || (!editId && caseMode === "existing" ? !linkCaseId : (!form.case_number || !form.title))} className="w-full">
                {saveMutation.isPending ? "Saving..." : editId ? "Update Case" : caseMode === "existing" ? "Link case to client" : "Create Case"}
              </Button>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="bg-card border border-border shadow-sm rounded-xl overflow-hidden">
        {/* Toolbar */}
        <div className="p-4 border-b border-border bg-muted/10 flex flex-col sm:flex-row justify-between items-center gap-4">
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input placeholder="Search case number or title..." className="pl-9 bg-background" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="flex items-center gap-2 bg-background border border-input rounded-md px-3 py-2 text-sm">
              <Filter className="w-4 h-4 text-muted-foreground" />
              <span className="text-muted-foreground font-medium hidden sm:inline">Status:</span>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-32 h-6 border-0 p-0 focus:ring-0 shadow-none bg-transparent font-semibold capitalize">
                  <SelectValue placeholder="Filter status" />
                </SelectTrigger>
                <SelectContent>
                  {CASE_STATUS_FILTER.map(s => (
                    <SelectItem key={s} value={s} className="capitalize">{s === "all" ? "All" : s === "not applicable" ? "Not Applicable" : s.charAt(0).toUpperCase() + s.slice(1)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2 bg-background border border-input rounded-md px-3 py-2 text-sm">
              <span className="text-muted-foreground font-medium hidden sm:inline text-xs">Sort:</span>
              <Select value={sortBy} onValueChange={(v: any) => setSortBy(v)}>
                <SelectTrigger className="w-28 h-6 border-0 p-0 focus:ring-0 shadow-none bg-transparent font-semibold text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="created_at">Newest</SelectItem>
                  <SelectItem value="next_hearing_date">Next Hearing</SelectItem>
                  <SelectItem value="case_number">Case No.</SelectItem>
                  <SelectItem value="title">Title</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {/* Bulk action bar */}
        {selectedIds.size > 0 && (
          <div className="px-4 py-2.5 bg-primary/5 border-b border-border flex items-center gap-3">
            <CheckSquare className="w-4 h-4 text-primary" />
            <span className="text-sm font-semibold text-primary">{selectedIds.size} selected</span>
            <div className="flex items-center gap-2 ml-auto">
              <Button
                size="sm"
                variant="outline"
                disabled={ecourtsRefreshMutation.isPending}
                onClick={() => ecourtsRefreshMutation.mutate(cases.filter(c => selectedIds.has(c.id)))}
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${ecourtsRefreshMutation.isPending ? "animate-spin" : ""}`} />
                {ecourtsRefreshMutation.isPending ? "Checking court..." : "Refresh eCourts"}
              </Button>
              <Button size="sm" variant="outline" onClick={handleBulkExport}>
                <Download className="w-3.5 h-3.5 mr-1.5" /> Export Selected
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={bulkDeleteMutation.isPending}
                onClick={() => bulkDeleteMutation.mutate(Array.from(selectedIds))}
              >
                <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                {bulkDeleteMutation.isPending ? "Deleting..." : "Delete Selected"}
              </Button>
            </div>
          </div>
        )}

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 border-b border-border text-muted-foreground">
              <tr>
                <th className="py-3.5 px-4 w-10">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={toggleAll}
                    className="rounded border-border accent-primary cursor-pointer"
                  />
                </th>
                <th className="text-left py-3.5 px-5 font-semibold text-[11px] uppercase tracking-widest">Case ID</th>
                <th className="text-left py-3.5 px-5 font-semibold text-[11px] uppercase tracking-widest">Title</th>
                <th className="text-left py-3.5 px-5 font-semibold text-[11px] uppercase tracking-widest">Stage / Side</th>
                <th className="text-left py-3.5 px-5 font-semibold text-[11px] uppercase tracking-widest">Court</th>
                <th className="text-left py-3.5 px-5 font-semibold text-[11px] uppercase tracking-widest">Next Hearing</th>
                <th className="text-left py-3.5 px-5 font-semibold text-[11px] uppercase tracking-widest">Status</th>
                <th className="text-right py-3.5 px-5 font-semibold text-[11px] uppercase tracking-widest">Actions</th>
              </tr>
            </thead>
            <tbody>
              {paginatedItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-16 text-center">
                    <div className="flex flex-col items-center justify-center">
                      <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                        <BriefcaseBusiness className="w-8 h-8 text-muted-foreground opacity-50" />
                      </div>
                      <p className="text-base font-semibold text-foreground">No cases found</p>
                      <p className="text-sm text-muted-foreground mt-1 max-w-sm">We couldn't find any cases matching your criteria. Try adjusting your search filters or create a new case.</p>
                    </div>
                  </td>
                </tr>
              ) : paginatedItems.map(c => {
                const sConf = CASE_STATUS_CONFIG[c.status as CaseStatus] ?? CASE_STATUS_CONFIG["open"];
                const isSelected = selectedIds.has(c.id);
                return (
                  <tr
                    key={c.id}
                    className={`border-b border-border last:border-0 hover:bg-muted/30 transition-colors group ${isSelected ? "bg-primary/5" : ""}`}
                  >
                    <td className="py-4 px-4">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleRow(c.id)}
                        className="rounded border-border accent-primary cursor-pointer"
                      />
                    </td>
                    <td className="py-4 px-5">
                      <Link to={`/cases/${c.id}`} className="font-mono font-medium text-primary hover:bg-primary/10 transition-colors bg-primary/5 px-2 py-1 rounded inline-block text-xs border border-primary/20">
                        {c.case_number}
                      </Link>
                    </td>
                    <td className="py-4 px-5">
                      <Link to={`/cases/${c.id}`} className="font-semibold text-foreground hover:text-primary transition-colors hover:underline">
                        {c.title}
                      </Link>
                      {c.court_type && <p className="text-xs text-muted-foreground mt-0.5">{c.court_type}</p>}
                    </td>
                    <td className="py-4 px-5">
                      <div className="flex flex-col gap-1">
                        <span className="text-sm font-medium text-foreground flex items-center gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-blue-500/50" />
                          {c.case_stage || <span className="text-muted-foreground italic text-xs">—</span>}
                        </span>
                        <span className="text-xs text-muted-foreground flex items-center gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-purple-500/50" />
                          {c.case_side || <span className="italic">—</span>}
                        </span>
                      </div>
                    </td>
                    <td className="py-4 px-5 text-muted-foreground font-medium">{c.court_name || "—"}</td>
                    <td className="py-4 px-5 text-muted-foreground text-xs font-medium">{c.next_hearing_date || "—"}</td>
                    <td className="py-4 px-5">
                      <span className={`inline-flex items-center px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider border ${sConf.bg} ${sConf.text} ${sConf.border}`}>
                        {c.status}
                      </span>
                    </td>
                    <td className="py-4 px-5 text-right">
                      <div className="flex items-center justify-end gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={!isValidCnr(c.cnr_number) || ecourtsRefreshMutation.isPending}
                          onClick={() => ecourtsRefreshMutation.mutate([c])}
                          className="h-8 w-8 hover:bg-emerald-500/10 hover:text-emerald-600 transition-colors"
                          title={isValidCnr(c.cnr_number) ? "Refresh from eCourts" : "Add a valid CNR to enable refresh"}
                        >
                          <RefreshCw className={`w-4 h-4 ${ecourtsRefreshMutation.isPending && ecourtsRefreshMutation.variables?.some(row => row.id === c.id) ? "animate-spin" : ""}`} />
                        </Button>
                        <Link to={`/cases/${c.id}`} className="h-8 w-8 inline-flex items-center justify-center rounded-md hover:bg-primary/10 hover:text-primary transition-colors text-muted-foreground">
                          <Eye className="w-4 h-4" />
                        </Link>
                        <Button variant="ghost" size="icon" onClick={() => openEdit(c)} className="h-8 w-8 hover:bg-primary/10 hover:text-primary transition-colors">
                          <Pencil className="w-4 h-4" />
                        </Button>
                        <DeleteConfirm onConfirm={() => deleteMutation.mutate(c.id)} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {paginatedItems.length > 0 && (
          <div className="border-t border-border p-4 bg-muted/10">
            <TablePagination currentPage={currentPage} totalPages={totalPages} totalItems={totalItems} startIndex={startIndex} pageSize={10} onPrev={prevPage} onNext={nextPage} onGoTo={goToPage} />
          </div>
        )}
      </div>
    </div>
  );
}
