// The picture on a use case's sample prompt card in the Use Case Gallery
// (ENG-5106): an icon for what that prompt makes, not only its use case, so
// the cards tell apart at a glance. Keyed by the sample's English label, the
// stable name the console and the analytics use too (consoleHandoff.sampleId).
// A sample missing here falls back to its use case's icon.

import {
  Activity, BookOpen, Blocks, Briefcase, Bug, Calculator, CalendarCheck, CalendarClock, CalendarDays,
  ChartGantt, ChartPie, ChartScatter, ClipboardCheck, Cpu, Dumbbell, FileSignature, FileText, Gamepad2,
  Gauge, GraduationCap, Grid2x2, Grid3x3, Handshake, HardDrive, History, Landmark, LayoutDashboard,
  Lightbulb, ListChecks, ListOrdered, ListTodo, Map, Medal, Megaphone, MessagesSquare, Newspaper,
  PartyPopper, Receipt, Reply, Rocket, Scale, Send, ShieldCheck, Store, Target, TrendingUp, UserMinus,
  UserPlus, Users, WandSparkles, Workflow,
} from 'lucide-react';

const PICTURES = {
  // Slides
  'Build quarterly sales performance dashboard': TrendingUp,
  'Analyze competitor landscape and positioning': Target,
  'Automate weekly team status reporting': CalendarCheck,
  'Research market opportunity for product launch': Rocket,
  "Draft this week's update from last week's": History,
  'Turn a report into a presentation': FileText,
  // Reports
  'A report that updates itself': CalendarClock,
  'Find out why sales fell': TrendingUp,
  "Compare this month's sales with last month's": ChartPie,
  'Build a marketing dashboard with filters': Megaphone,
  // Email
  'Find new leads and write the first email': UserPlus,
  'Write a product launch in four emails': Megaphone,
  'Find the emails nobody answered': Reply,
  // Website
  'Build an online store for a small business': Store,
  'Build a landing page for a product launch': Rocket,
  'Build a dashboard website': LayoutDashboard,
  'Build a portfolio website': Briefcase,
  'Build a company blog': Newspaper,
  'Build a project status page': Activity,
  'Build a team offsite invitation page': PartyPopper,
  'Build a feature announcement page': Megaphone,
  // Apps
  'Build employee onboarding workflow app': UserPlus,
  'Build expense reporting and approval app': Receipt,
  'Build fitness tracking app with check-ins': Dumbbell,
  'Build study planning and progress tool': GraduationCap,
  'Build customer feedback collection app': MessagesSquare,
  'Build a quote or invoice generator': Calculator,
  'Explain an error and suggest a fix': Bug,
  'Build a habit tracker': ListChecks,
  // Spreadsheet
  'Track project tasks across lifecycle elegantly': ListTodo,
  'Compile a North America AI conference calendar': CalendarDays,
  'Create acquisition due diligence checklist': ClipboardCheck,
  'Compare top VLM models using Hugging Face data': Scale,
  'Calculate IRR for investment cash flows': Calculator,
  'Clean up my spreadsheet and chart it': WandSparkles,
  'Pull key terms out of a contract': FileSignature,
  'Turn a bank statement into a spreadsheet': Landmark,
  // Visualization
  'Show weekly sales activity via heatmap': Grid3x3,
  'Generate customer churn analysis and insights': UserMinus,
  'Track monthly KPIs across departments': Gauge,
  'Analyze competitor landscape across market segments': ChartScatter,
  'Build a project rollout timeline': ChartGantt,
  'Map a process as a diagram': Workflow,
  // Wide Research
  'Conduct comprehensive market sizing analysis': ChartPie,
  'Conduct deep competitor benchmarking study': Medal,
  'Research emerging technology landscape': Cpu,
  'Conduct investment due diligence research': ShieldCheck,
  'Research customer personas and journey maps': Users,
  'Summarize a document and draft my reply': Reply,
  'Choose a local model that fits my computer': HardDrive,
  'Review what is on my plate this week': CalendarClock,
  'Research a prospect and draft outreach': Send,
  'Coach me on a deal from a call transcript': Handshake,
  'Turn meeting notes into action items': ListChecks,
  "Map a competitor's go-to-market": Map,
  'Make a study guide from course material': BookOpen,
  'Build a ranked lead list': ListOrdered,
  // Games
  'Classic snake game': Gamepad2,
  'Neon falling blocks': Blocks,
  'Firefly memory sequence': Lightbulb,
  'Celestial merge 2048': Grid2x2,
  'Paper plane tap flyer': Send,
};

/** The icon for a sample's card, or null to use its use case's. */
export function samplePicture(sample) {
  return (sample && PICTURES[sample.label]) || null;
}
