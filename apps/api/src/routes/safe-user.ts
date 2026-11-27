import type { Role, SafeUser, UserStatus } from "@dravya/shared";

/** Explicit projection; password_hash, push_token, and device data are never selected. */
export const SAFE_USER_COLUMNS =
  "id, employee_code, full_name, email, phone, role, status, manager_id, must_change_password, created_at";

export type SafeUserRow = {
  id: string;
  employee_code: string | null;
  full_name: string;
  email: string;
  phone: string;
  role: Role;
  status: UserStatus;
  manager_id: string | null;
  must_change_password: boolean;
  created_at: Date | string;
};

export function toSafeUser(row: SafeUserRow): SafeUser {
  return {
    id: row.id,
    employee_code: row.employee_code,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    status: row.status,
    manager_id: row.manager_id,
    must_change_password: row.must_change_password,
    created_at: new Date(row.created_at).toISOString(),
  };
}
