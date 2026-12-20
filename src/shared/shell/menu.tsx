import {
  Activity,
  BookOpen,
  ClipboardCheck,
  FilePlus2,
  FolderOpen,
  Gauge,
  GraduationCap,
  Inbox,
  Layers,
  LayoutDashboard,
  MessageCircleQuestion,
  MessageSquare,
  Network,
  PawPrint,
  Receipt,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
} from 'lucide-react'
import type { ReactNode } from 'react'
import type { TranslateFn } from '../../i18n'
import type { Role } from '../types'

export interface NavItem {
  to: string
  label: string
  icon: ReactNode
  badge?: number
}

export type MenuBadges = { queue?: number; questions?: number; pacsCount?: number }

/** The pages of a role's main menu: the sidebar shows them, the search (Cmd+K) offers them. */
export function menuItems(role: Role, t: TranslateFn, { queue = 0, questions = 0, pacsCount = 0 }: MenuBadges = {}): NavItem[] {
  const ic = 'h-[18px] w-[18px] shrink-0'
  const menus: Record<Role, NavItem[]> = {
    vet: [
      { to: '/', label: t('nav.dashboard'), icon: <LayoutDashboard className={ic} /> },
      { to: '/vakalar/yeni', label: t('nav.newCase'), icon: <FilePlus2 className={ic} /> },
      { to: '/vakalar', label: t('nav.cases'), icon: <FolderOpen className={ic} /> },
      { to: '/hastalar', label: t('nav.patients'), icon: <PawPrint className={ic} /> },
      { to: '/pacs', label: t('nav.pacsInbox'), icon: <Inbox className={ic} />, badge: pacsCount },
      { to: '/sorular', label: t('nav.askExpert'), icon: <MessageCircleQuestion className={ic} />, badge: questions },
      { to: '/mesajlar', label: t('nav.messages'), icon: <MessageSquare className={ic} /> },
    ],
    expert: [
      { to: '/', label: t('nav.expertOverview'), icon: <LayoutDashboard className={ic} /> },
      { to: '/kuyruk', label: t('nav.expertWorklist'), icon: <ClipboardCheck className={ic} />, badge: queue },
      { to: '/sorular', label: t('nav.vetQuestions'), icon: <MessageCircleQuestion className={ic} />, badge: questions },
      { to: '/ai-tekrar', label: t('nav.expertAiAnalysis'), icon: <Sparkles className={ic} /> },
      { to: '/ai-dersleri', label: t('nav.aiLessons'), icon: <GraduationCap className={ic} /> },
      { to: '/vakalar', label: t('nav.cases'), icon: <FolderOpen className={ic} /> },
      { to: '/mesajlar', label: t('nav.expertMessages'), icon: <MessageSquare className={ic} /> },
    ],
    clinic_owner: [
      { to: '/', label: t('nav.clinicBoard'), icon: <LayoutDashboard className={ic} /> },
      { to: '/vakalar', label: t('nav.clinicCases'), icon: <FolderOpen className={ic} /> },
      { to: '/hastalar', label: t('nav.patients'), icon: <PawPrint className={ic} /> },
      { to: '/ekibim', label: t('nav.clinicTeam'), icon: <Users className={ic} /> },
      { to: '/pacs', label: t('nav.pacsInbox'), icon: <Inbox className={ic} />, badge: pacsCount },
      { to: '/mesajlar', label: t('nav.expertMessages'), icon: <MessageSquare className={ic} /> },
      { to: '/guvenlik', label: t('nav.security'), icon: <ShieldAlert className={ic} /> },
    ],
    admin: [
      { to: '/', label: t('nav.systemSummary'), icon: <LayoutDashboard className={ic} /> },
      { to: '/mesajlar', label: t('nav.messagesSupport'), icon: <MessageSquare className={ic} /> },
      { to: '/radyologlarim', label: t('nav.myRadiologists'), icon: <Wallet className={ic} /> },
      { to: '/faturalama', label: t('nav.billing'), icon: <Receipt className={ic} /> },
      { to: '/kullanicilar', label: t('nav.users'), icon: <ShieldCheck className={ic} /> },
      { to: '/guvenlik', label: t('nav.security'), icon: <ShieldAlert className={ic} /> },
      { to: '/moduller', label: t('nav.modules'), icon: <Layers className={ic} /> },
      { to: '/bilgi-tabani', label: t('nav.knowledgeBase'), icon: <BookOpen className={ic} /> },
      { to: '/sistem', label: t('nav.systemStatus'), icon: <Activity className={ic} /> },
      { to: '/ai-mimarisi', label: t('nav.aiArchitecture'), icon: <Network className={ic} /> },
      { to: '/model-performansi', label: t('nav.modelPerformance'), icon: <Gauge className={ic} /> },
      { to: '/ai-dersleri', label: t('nav.aiLessons'), icon: <GraduationCap className={ic} /> },
    ],
  }
  return menus[role]
}
