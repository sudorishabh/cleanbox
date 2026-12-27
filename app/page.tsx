import { APP_NAME, APP_TAGLINE } from "@/lib/config";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-3 px-6">
      <h1 className="text-3xl font-semibold tracking-tight">{APP_NAME}</h1>
      <p className="font-serif text-lg text-muted-foreground">{APP_TAGLINE}</p>
    </main>
  );
}
