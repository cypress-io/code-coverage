/// <reference types="cypress" />
it('works', () => {
  cy.visit('/')
  cy.contains('Page body')

  cy.window()
    .invoke('reverse', 'super')
    .should('equal', 'repus')

  cy.window().should('have.property', '__coverage__').then((coverage) => {
    if (Cypress.platform === 'win32') {
      // The instrumenter and the reporter can use different drive letter casing.
      for (const entry of Object.values(coverage)) {
        entry.path = entry.path.replace(/^[a-z](?=:)/i, (drive) =>
          drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase()
        )
      }
    }
  })
})
