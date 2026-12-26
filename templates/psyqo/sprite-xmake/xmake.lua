includes("third_party/nugget/psyqo")

target("{{projectName}}", function()
    add_rules("psyqo.app")
    add_files("*.cpp")
end)

target("{{projectName}}.ps-exe", function()
    add_deps("{{projectName}}")
    add_rules("ps-exe")
end)
