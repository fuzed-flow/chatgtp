import React from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export default function CopyButton({ value, label = "text" }) {
  const handleCopy = async event => {
    event.preventDefault();
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label.charAt(0).toUpperCase()}${label.slice(1)} copied`);
    } catch {
      toast.error("Could not copy. Select and copy the text manually.");
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-8 w-8 shrink-0 text-slate-500 hover:text-slate-900"
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      disabled={!value}
      onClick={handleCopy}
    >
      <Copy className="h-4 w-4" aria-hidden="true" />
    </Button>
  );
}
