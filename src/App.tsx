import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from '@/components/AppLayout';
import { AuthProvider, RequireAuth } from '@/lib/auth';
import { LoginPage } from '@/pages/Login';
import { Dashboard } from '@/pages/Dashboard';
import { Settings } from '@/pages/Settings';
import { Reports } from '@/pages/Reports';
import { DocumentsPage } from '@/pages/Documents';
import { ImportExport } from '@/pages/ImportExport';
import { BackupPage } from '@/pages/Backup';
import { AlertsPage } from '@/pages/Alerts';
import { MasterPage } from '@/features/masters/MasterPage';
import { partyConfig } from '@/features/parties/partyConfig';
import { vehicleConfig } from '@/features/vehicles/vehicleConfig';
import { driverConfig } from '@/features/drivers/driverConfig';
import { materialConfig, stationConfig, vendorConfig } from '@/features/materials/materialConfig';
import { LrForm } from '@/features/lr/LrForm';
import { LrView } from '@/features/lr/LrView';
import { LrRegister } from '@/features/lr/LrRegister';
import { InvoiceForm } from '@/features/billing/InvoiceForm';
import { InvoiceList, InvoiceView, NotesPage } from '@/features/billing/InvoicePages';
import { LedgerPage, PaymentForm, PaymentList } from '@/features/payments/PaymentPages';
import { ExpenseList, TripList, TripView, VendorPayments } from '@/features/operations/OperationsPages';

/**
 * /login is the only page reachable without a session. Every other page sits inside
 * <RequireAuth>, which redirects to /login (the server also refuses every data call with 401).
 */
export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
      <Routes>
        <Route path="login" element={<LoginPage />} />
        <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
          <Route index element={<Dashboard />} />
          <Route path="lr" element={<LrRegister />} />
          <Route path="lr/new" element={<LrForm key="new" />} />
          <Route path="lr/:id" element={<LrView />} />
          <Route path="lr/:id/edit" element={<LrForm key="edit" />} />
          <Route path="billing" element={<InvoiceList />} />
          <Route path="billing/new" element={<InvoiceForm key="new" />} />
          <Route path="billing/notes" element={<NotesPage />} />
          <Route path="billing/:id" element={<InvoiceView />} />
          <Route path="billing/:id/edit" element={<InvoiceForm key="edit" />} />
          <Route path="payments" element={<PaymentList />} />
          <Route path="payments/new" element={<PaymentForm key="new" />} />
          <Route path="payments/:id" element={<PaymentForm key="view" />} />
          <Route path="ledger" element={<LedgerPage kind="party" />} />
          <Route path="ledger/:partyId" element={<LedgerPage kind="party" />} />
          <Route path="trips" element={<TripList />} />
          <Route path="trips/:id" element={<TripView />} />
          <Route path="expenses" element={<ExpenseList />} />
          <Route path="vendors" element={<MasterPage key="vendors" config={vendorConfig} />} />
          <Route path="vendors/payments" element={<VendorPayments />} />
          <Route path="vendors/:vendorId/ledger" element={<LedgerPage kind="vendor" />} />
          <Route path="vendor-ledger" element={<LedgerPage kind="vendor" />} />
          <Route path="parties" element={<MasterPage key="parties" config={partyConfig} />} />
          <Route path="vehicles" element={<MasterPage key="vehicles" config={vehicleConfig} />} />
          <Route path="drivers" element={<MasterPage key="drivers" config={driverConfig} />} />
          <Route path="materials" element={<MasterPage key="materials" config={materialConfig} />} />
          <Route path="stations" element={<MasterPage key="stations" config={stationConfig} />} />
          <Route path="reports" element={<Reports />} />
          <Route path="documents" element={<DocumentsPage />} />
          <Route path="import" element={<ImportExport />} />
          <Route path="backup" element={<BackupPage />} />
          <Route path="alerts" element={<AlertsPage />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
