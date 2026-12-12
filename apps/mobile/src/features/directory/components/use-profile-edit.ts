import { useCallback, useState } from "react";
import { useToast } from "../../../components/toast";
import type { DirectoryChemist, DirectoryDoctor } from "../models";
import { buildProfilePatch, currentValue, describeProfileEditError, FIELD_SPEC, type FieldAction } from "../profile-edit";
import { useUpdateProfileField } from "../use-directory-data";

/** Open / close + save state of the profile field modal; on success it closes and confirms with a toast. */
export function useProfileEdit(entity: DirectoryDoctor | DirectoryChemist | null) {
  const toast = useToast();
  const mutation = useUpdateProfileField();
  const [action, setAction] = useState<FieldAction | null>(null);
  const [session, setSession] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback((next: FieldAction) => {
    setError(null);
    setAction(next);
    setSession((count) => count + 1);
  }, []);
  const close = useCallback(() => {
    if (!mutation.isPending) setAction(null);
  }, [mutation.isPending]);

  /** Resolves once the request settles, so a single-press gate stays locked for the whole round trip. */
  const save = useCallback(
    async (raw: string | null): Promise<void> => {
      if (entity === null || action === null || mutation.isPending) return;
      const patch = buildProfilePatch(entity.kind, action.field, raw);
      if (!patch.ok) {
        setError(patch.error);
        return;
      }
      setError(null);
      try {
        await mutation.mutateAsync({ id: entity.id, patch });
        setAction(null);
        toast.show(`${FIELD_SPEC[action.field].label} saved.`, "info");
      } catch (err) {
        setError(describeProfileEditError(err));
      }
    },
    [entity, action, mutation, toast],
  );

  return {
    action,
    /** Changes on every open so the modal starts from the stored value each time. */
    session,
    initial: entity !== null && action !== null ? currentValue(entity, action.field) : null,
    error,
    saving: mutation.isPending,
    open,
    close,
    save,
  };
}
