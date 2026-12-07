import * as fs from 'fs'
import * as path from 'path'

import {
  AGENTS_SKILLS_DIR,
  AGENTS_SKILLS_GITIGNORE,
  buildAgentsSkillsGitignore,
  listSkillNames,
  writeFileIfChanged
} from './skills-common'

function main() {
  let skillNames: string[]
  try {
    skillNames = listSkillNames()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`skills:sync failed: ${message}`)
    process.exit(1)
  }

  for (const skillName of skillNames) {
    const agentsSkillDir = path.join(AGENTS_SKILLS_DIR, skillName)
    if (!fs.existsSync(agentsSkillDir)) {
      console.error(`skills:sync failed: .agents/skills/${skillName} is missing`)
      process.exit(1)
    }
  }

  const agentsGitignore = buildAgentsSkillsGitignore(skillNames)
  if (writeFileIfChanged(AGENTS_SKILLS_GITIGNORE, agentsGitignore)) {
    console.log('skills:sync updated 1 file:\n- .agents/skills/.gitignore')
    return
  }

  console.log(`skills:sync up-to-date (${skillNames.length} public skill${skillNames.length === 1 ? '' : 's'})`)
}

main()
