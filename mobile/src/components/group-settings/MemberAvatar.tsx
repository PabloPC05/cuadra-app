// Kept for existing call sites: the shared Avatar now shows member photos by itself.
import { Avatar } from '@/components/ui';
import type { Member } from '@/lib/domain';

export interface MemberAvatarProps {
  member: Pick<Member, 'name' | 'color' | 'archived' | 'photo'>;
  size?: number;
  /** Unused (the store finds the group that owns the photo); kept for compatibility. */
  gid?: string;
}

export function MemberAvatar({ member, size = 36 }: MemberAvatarProps) {
  return <Avatar member={member} size={size} />;
}
