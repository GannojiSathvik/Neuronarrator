import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Sign-in, the guard and the library all run against the in-memory fake (src/test/fakeSupabase.ts)
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fakeSupabase")).fake.client,
}));

import { fake } from "@/test/fakeSupabase";
import { libraryStore } from "@/lib/libraryStore";
import { LOGIN_MESSAGES } from "@/lib/loginMessages";
import Login from "@/pages/Login";
import { AuthProvider } from "./AuthProvider";
import { RequireAuth } from "./RequireAuth";
import { SignOutButton } from "./SignOutButton";

const Where = () => {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
};
const Page = ({ name }: { name: string }) => (
  <main>
    <h1>{name}</h1>
    <SignOutButton />
  </main>
);

/** The app's routes, with stand-ins for the three protected pages. */
const renderApp = (path: string) =>
  render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Where />
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<RequireAuth><Page name="Memory space" /></RequireAuth>} />
          <Route path="/vision" element={<RequireAuth><Page name="Live vision" /></RequireAuth>} />
          <Route path="/database" element={<RequireAuth><Page name="Database" /></RequireAuth>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );

const where = () => screen.getByTestId("where").textContent;
const fillIn = (email: string, password: string) => {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
};

beforeEach(async () => {
  await libraryStore.setUser(null);
  fake.reset();
});

describe("the login guard", () => {
  it.each(["/", "/vision", "/database"])("sends a signed-out visitor from %s to the sign-in page", async (path) => {
    renderApp(path);
    await waitFor(() => expect(where()).toBe("/login"));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByText("Memory space")).toBeNull();
    expect(screen.queryByText("Live vision")).toBeNull();
    expect(screen.queryByText("Database")).toBeNull();
  });

  it("says it is checking before it knows, without showing the page", () => {
    renderApp("/database");
    expect(screen.getByRole("status").textContent).toBe("Checking your sign-in…");
    expect(screen.queryByText("Database")).toBeNull();
  });

  it("shows the page to a user whose session is already saved in this browser", async () => {
    fake.signInAs("user-a");
    renderApp("/database");
    expect(await screen.findByRole("heading", { name: "Database" })).toBeTruthy();
    expect(where()).toBe("/database");
    await waitFor(() => expect(libraryStore.getSnapshot()).toMatchObject({ status: "ready", userId: "user-a" }));
  });

  it("returns to the page that was asked for after signing in, query string included", async () => {
    await fake.client.auth.signUp({ email: "asha@example.test", password: "secret1" });
    fake.signOut();
    renderApp("/vision?person=abc");
    await waitFor(() => expect(where()).toBe("/login"));
    fillIn("asha@example.test", "secret1");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Live vision" })).toBeTruthy();
    expect(where()).toBe("/vision?person=abc");
  });

  it("sends the user back to sign-in and empties the library on sign-out", async () => {
    fake.signInAs("user-a");
    fake.tables.people.push({ id: "p1", user_id: "user-a", name: "Arjun", relation: "Friend", descriptor: null, last_seen: null, created_at: "2026-01-01T00:00:00+00:00", is_sample: false });
    renderApp("/");
    await screen.findByRole("heading", { name: "Memory space" });
    await waitFor(() => expect(libraryStore.getSnapshot().people).toHaveLength(1));
    expect(screen.getByText("user-a@example.test")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(where()).toBe("/login"));
    await waitFor(() => expect(libraryStore.getSnapshot()).toMatchObject({ status: "signed-out", people: [] }));
  });

  it("loads the next user's library when a different user signs in", async () => {
    fake.tables.people.push({ id: "p2", user_id: "user-b", name: "Meera", relation: "Family", descriptor: null, last_seen: null, created_at: "2026-01-01T00:00:00+00:00", is_sample: false });
    fake.signInAs("user-a");
    renderApp("/");
    await waitFor(() => expect(libraryStore.getSnapshot()).toMatchObject({ status: "ready", userId: "user-a", people: [] }));
    act(() => fake.signOut());
    act(() => fake.signInAs("user-b"));
    await waitFor(() => expect(libraryStore.getSnapshot().people.map((person) => person.name)).toEqual(["Meera"]));
  });
});

describe("the sign-in page", () => {
  it("labels its fields and offers both signing in and creating an account", async () => {
    renderApp("/login");
    expect(screen.getByLabelText("Email").getAttribute("type")).toBe("email");
    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("current-password");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    expect(screen.getByRole("heading", { name: "Create an account" })).toBeTruthy();
    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("new-password");
  });

  it("creates an account and goes straight in when email confirmation is off", async () => {
    renderApp("/login");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    fillIn("new@example.test", "secret1");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    expect(await screen.findByRole("heading", { name: "Memory space" })).toBeTruthy();
    expect(where()).toBe("/");
  });

  it("explains what to do when sign-up gives no session because email confirmation is on", async () => {
    fake.confirmEmail = true;
    renderApp("/login");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    fillIn("new@example.test", "secret1");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(LOGIN_MESSAGES.confirmEmail));
    expect(LOGIN_MESSAGES.confirmEmail).toMatch(/confirmation email/);
    expect(LOGIN_MESSAGES.confirmEmail).toMatch(/turn off “Confirm email”/);
    expect(where()).toBe("/login");
    // Signing in before confirming is explained too
    fillIn("new@example.test", "secret1");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe(LOGIN_MESSAGES.notConfirmed);
  });

  it("announces a wrong password as an alert and moves focus to it", async () => {
    await fake.client.auth.signUp({ email: "asha@example.test", password: "secret1" });
    fake.signOut();
    renderApp("/login");
    fillIn("asha@example.test", "wrong-password");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(LOGIN_MESSAGES.wrongDetails);
    expect(document.activeElement).toBe(alert);
    expect(where()).toBe("/login");
  });

  it("asks for both fields and a long enough password before calling the server", async () => {
    const signUp = vi.spyOn(fake.client.auth, "signUp");
    renderApp("/login");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Enter your email and your password.");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    fillIn("new@example.test", "123");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    expect((await screen.findByRole("alert")).textContent).toBe(LOGIN_MESSAGES.weakPassword);
    expect(signUp).not.toHaveBeenCalled();
    signUp.mockRestore();
  });

  it("says so when the sign-in service cannot be reached", async () => {
    renderApp("/login");
    fake.failWith({ message: "TypeError: Failed to fetch" });
    fillIn("asha@example.test", "secret1");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe(LOGIN_MESSAGES.unreachable);
  });

  it("is not signed out again by a slow answer about the session saved at start-up", async () => {
    // getSession() was asked before the sign-up and answers "nobody" after it
    let answer: (value: { data: { session: null }; error: null }) => void = () => undefined;
    const slow = vi.spyOn(fake.client.auth, "getSession").mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    renderApp("/login");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    fillIn("new@example.test", "secret1");
    fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
    await screen.findByRole("heading", { name: "Memory space" });
    await act(async () => answer({ data: { session: null }, error: null }));
    slow.mockRestore();
    expect(where()).toBe("/");
    expect(screen.getByRole("heading", { name: "Memory space" })).toBeTruthy();
  });

  it("does not stay on the sign-in page for a user who is already signed in", async () => {
    fake.signInAs("user-a");
    renderApp("/login");
    await waitFor(() => expect(where()).toBe("/"));
  });
});
