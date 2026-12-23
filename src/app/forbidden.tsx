import Link from "next/link";
import { LockIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

export default function Forbidden() {
  return (
    <Empty className="my-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LockIcon />
        </EmptyMedia>
        <EmptyTitle>You don&apos;t have access to this page</EmptyTitle>
        <EmptyDescription>Your role doesn&apos;t include it. If you need it for your work, ask your admin to change your role.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Link href="/claims" className={buttonVariants({ variant: "outline" })}>
          Back to the queue
        </Link>
      </EmptyContent>
    </Empty>
  );
}
