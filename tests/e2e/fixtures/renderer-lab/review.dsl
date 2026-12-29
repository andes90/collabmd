workspace "Review" {
    model {
        author = person "Author"
        docs = softwareSystem "Documents" {
            editor = container "Editor"
            vault = container "Vault"
        }
        author -> docs "Reviews notes"
        author -> editor "Edits"
        editor -> vault "Saves"
    }
    views {
        systemContext docs "Context" {
            include *
            autoLayout lr
        }
        container docs "Containers" {
            include *
            autoLayout lr
        }
    }
}
