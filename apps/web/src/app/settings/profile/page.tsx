import type { Metadata } from 'next';
import { Field, Flash, Unavailable } from '@/components/ui';
import { requireUser } from '@/lib/session';
export const metadata: Metadata = { title: 'Profile' };

export default async function Profile({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const user = await requireUser('/settings/profile');
  if (!user.ok) return <Unavailable />;
  const p = user.me.profile;
  return (
    <>
      <h1>Your profile</h1>
      <Flash e={q.e} m={q.m} />
      <form method="post" action="/api/account/profile">
        <Field id="displayName" label="Display name" autoComplete="name" maxLength={80} defaultValue={p.displayName} />
        <Field id="username" label="Username" autoComplete="username" pattern="[A-Za-z0-9_]{3,30}" minLength={3} maxLength={30} defaultValue={p.username} hint="3-30 letters, digits or underscores. Your old username stays on record." />
        <div className="field">
          <label htmlFor="bio">About you</label>
          <textarea id="bio" name="bio" rows={4} maxLength={500} defaultValue={p.bio ?? ''} aria-describedby="bio-hint" />
          <p className="hint" id="bio-hint">Up to 500 characters.</p>
        </div>
        <Field id="city" label="City" required={false} maxLength={80} defaultValue={p.city ?? ''} autoComplete="address-level2" />
        <Field id="countryCode" label="Country code" required={false} pattern="[A-Za-z]{2}" maxLength={2} defaultValue={p.countryCode ?? ''} hint="Two letters, for example UG. Leave unchanged to keep it; it cannot be cleared yet." autoComplete="country" />
        <div className="field">
          <label htmlFor="visibility">Who can see your profile</label>
          <select id="visibility" name="visibility" defaultValue={p.visibility} aria-describedby="vis-hint">
            <option value="private">Only me (and administrators)</option>
            <option value="members">Signed-in members</option>
            <option value="public">Everyone</option>
          </select>
          <p className="hint" id="vis-hint">Your email address and date of birth are never shown to other people.</p>
        </div>
        <button className="primary" type="submit">Save profile</button>
      </form>
    </>
  );
}
