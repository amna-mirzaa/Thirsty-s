import Link from "next/link";
import { Card } from "@/components/ui";
import { requireOwnerPage } from "@/lib/auth";
import { getTicketTypes } from "@/lib/inventory";
import { AddBookForm } from "./add-book-form";

export default async function NewBookPage() {
  await requireOwnerPage();
  const ticketTypes = await getTicketTypes();
  return (
    <div className="space-y-4">
      <Link href="/books" className="text-sm text-blue-700 underline">
        ← Books
      </Link>
      <h1 className="text-2xl font-bold">Add a book</h1>
      <Card>
        <AddBookForm ticketTypes={ticketTypes} />
      </Card>
    </div>
  );
}
