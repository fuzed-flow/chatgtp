import { supabase } from "@/api/supabaseClient";

export async function convertChangeOrderToInvoice({ changeOrderId }) {
  if (!changeOrderId) throw new Error("Save and approve the change order before creating an invoice.");
  const { data, error } = await supabase.rpc("convert_change_order_to_invoice", {
    p_change_order_id: changeOrderId,
  });
  if (error) throw new Error(error.message || "The invoice could not be created.");
  if (!data?.id) throw new Error("The invoice conversion returned no invoice.");
  return data;
}
