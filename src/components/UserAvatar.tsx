'use client'

import { Avatar } from 'antd'
import type { User } from '../types'

const AVATAR_PALETTE = [
  '#262626',
  '#374151',
  '#1f3a5f',
  '#1e3a8a',
  '#312e81',
  '#4c1d95',
  '#581c87',
  '#701a75',
  '#831843',
  '#7f1d1d',
  '#7c2d12',
  '#14532d',
  '#134e4a',
  '#164e63',
] as const

export function UserAvatar({
  user,
  size = 32,
}: {
  user: Pick<User, 'email' | 'avatarUrl'>
  size?: number
}) {
  const email = user.email.trim().toLowerCase()
  let hash = 0
  for (const character of email) hash = (Math.imul(hash, 31) + character.codePointAt(0)!) | 0
  const background = AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length]

  return (
    <Avatar
      key={email}
      size={size}
      src={user.avatarUrl}
      alt="用户头像"
      style={{
        background,
        color: '#fff',
        fontSize: Math.round(size * 0.45),
      }}
    >
      {Array.from(email)[0]?.toUpperCase() || 'U'}
    </Avatar>
  )
}
