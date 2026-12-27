import { useState, type FormEvent } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError } from "@/components/ui/form-error";
import { Input } from "@/components/ui/input";
import { getErrorMessage } from "@/lib/errorMessage";

export function CreateFolderDialog({
  teamId,
  parentId,
  parentName,
  open,
  onOpenChange,
}: {
  teamId: Id<"teams"> | undefined;
  parentId: Id<"projects"> | undefined;
  parentName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const createFolder = useMutation(api.projects.create);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !teamId || !parentId) return;

    setIsCreating(true);
    setError(null);
    try {
      await createFolder({ teamId, name: name.trim(), parentId });
      onOpenChange(false);
      setName("");
    } catch (error) {
      setError(getErrorMessage(error, "Couldn't create the folder. Try again."));
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>
              Create a folder inside {parentName} to organize videos and sub-folders.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <Input
              placeholder="Folder name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
            <FormError message={error} className="mt-2" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || isCreating}>
              {isCreating ? "Creating..." : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
