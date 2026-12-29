# The form that adds a player

## 7.4 Interface

| French                                                                                                                      | English                                                                                                | IDs                          |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------- |
| — (ajout d'un joueur : premier choix de la liste des équipes, puis son explication tant qu'aucune saison n'est enregistrée) | Choose his current team / The teams come from the stats source, whose first read has not finished yet. | JOU-08, CL-JOU-20, CL-STA-29 |
| — (ajout d'un joueur : équipe non choisie, puis équipe absente de la liste)                                                 | Choose the team he plays for now. / This team is not in the list: choose another one.                  | JOU-08, CL-JOU-20            |
| — (ajout d'un joueur : bouton de la recherche des candidats, puis bouton d'enregistrement)                                  | Find the candidates / Add this player                                                                  | JOU-10, IHM-66               |
| — (ajout d'un joueur : candidat confirmé que la source ne liste plus)                                                       | The stats source no longer lists this player: find the candidates again.                               | JOU-10                       |
| — (ajout d'un joueur : candidat confirmé déjà lié à un autre joueur suivi)                                                  | You already follow this player as {player}, so nothing was added.                                      | CA-JOU-08, CL-JOU-04         |
| — (ajout d'un joueur : noms partagés signalés avant l'enregistrement)                                                       | Nothing is saved yet: check the names shared with other players, then add him again.                   | JOU-09, CL-JOU-04            |
| — (ajout d'un joueur : titre des erreurs, puis enregistrement impossible pour le moment)                                    | The player was not added / The app cannot add this player right now: try again in a few minutes.       | IHM-66                       |
