import { ReviewFlow } from "@/components/review-qr/review-flow";

/** Public page opened from the QR code. No login. */
export default async function ReviewPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <ReviewFlow slug={slug} />;
}
